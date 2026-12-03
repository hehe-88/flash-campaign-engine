import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PageRenderer } from '@flash/ui-materials';
import * as esbuild from 'esbuild';
import express, { type Express, type Request, type Response } from 'express';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { MultiTierPageLoader } from './cache/multi-tier-loader.js';
import type { SsrBootState } from './client/hydrate-entry.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SNAPSHOT_DIR = resolve(__dirname, '../../../storage/snapshots');

const PORT = Number(process.env.RENDER_ENGINE_PORT || 3000);
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6380';
const CORE_API_BASE = process.env.CORE_API_BASE || 'http://localhost:4000/api';
const SSR_TIMEOUT_MS = 800;

/**
 * 与控制面严格一致的 MurmurHash3 32-bit 灰度分桶实现（保证同一用户稳定命中同一版本）
 */
function murmurHash3_32(key: string, seed = 0x9747b28c): number {
  let h1 = seed >>> 0;
  const remainder = key.length & 3;
  const bytes = key.length - remainder;
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;
  let i = 0;
  while (i < bytes) {
    let k1 =
      (key.charCodeAt(i) & 0xff) |
      ((key.charCodeAt(i + 1) & 0xff) << 8) |
      ((key.charCodeAt(i + 2) & 0xff) << 16) |
      ((key.charCodeAt(i + 3) & 0xff) << 24);
    i += 4;
    k1 = Math.imul(k1, c1);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, c2);
    h1 ^= k1;
    h1 = (h1 << 13) | (h1 >>> 19);
    h1 = (Math.imul(h1, 5) + 0xe6546b64) >>> 0;
  }
  let k1 = 0;
  if (remainder === 3) k1 ^= (key.charCodeAt(i + 2) & 0xff) << 16;
  if (remainder >= 2) k1 ^= (key.charCodeAt(i + 1) & 0xff) << 8;
  if (remainder >= 1) {
    k1 ^= key.charCodeAt(i) & 0xff;
    k1 = Math.imul(k1, c1);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, c2);
    h1 ^= k1;
  }
  h1 ^= key.length;
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;
  return h1 >>> 0;
}

function parseCookieUid(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  const match = cookieHeader.match(/(?:^|;\s*)flash_uid=([^;]+)/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

function safeJsonForInlineScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function compileClientBundle(): Promise<string> {
  const entryFile = resolve(__dirname, './client/hydrate-entry.tsx');
  const result = await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    minify: true,
    define: {
      'process.env.NODE_ENV': '"production"',
    },
  });
  return result.outputFiles[0]?.text ?? '';
}

export async function createRenderServer(): Promise<{
  app: Express;
  loader: MultiTierPageLoader;
}> {
  const app = express();
  const loader = new MultiTierPageLoader({
    redisUrl: REDIS_URL,
    coreApiBase: CORE_API_BASE,
  });

  const clientBundleJs = await compileClientBundle();

  app.get('/assets/client-entry.js', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(clientBundleJs);
  });

  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      originPointerFetches: loader.originPointerFetches,
    });
  });

  /**
   * C 端秒开主渲染管线（灰度路由 -> L1 LRU -> L2 Redis Singleflight -> React 18 SSR -> 800ms 超时与异常 L3 静态兜底）
   */
  app.get('/p/:slug', async (req: Request, res: Response) => {
    const slug = String(req.params.slug || 'ny-2026');
    const queryUid = typeof req.query.uid === 'string' ? req.query.uid.trim() : '';
    let uid = queryUid || parseCookieUid(req.headers.cookie) || '';

    if (!uid) {
      uid = `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      res.setHeader('Set-Cookie', `flash_uid=${encodeURIComponent(uid)}; Path=/; Max-Age=2592000; SameSite=Lax`);
    }

    const renderPipeline = async () => {
      // 支持通过 ?simulate_fault=1 一键演练源站雪崩触发 L3 静态快照降级
      if (req.query.simulate_fault === '1') {
        throw new Error('Simulated upstream outage (?simulate_fault=1)');
      }

      const { data: pointer, tier } = await loader.getPagePointer(slug);
      const bucket = murmurHash3_32(`${slug}:${uid}`) % 100;
      const isGray =
        Boolean(pointer.grayReleaseId) && pointer.grayRatio > 0 && bucket < pointer.grayRatio;
      const targetReleaseId =
        isGray && pointer.grayReleaseId ? pointer.grayReleaseId : pointer.activeReleaseId;

      const [release, couponMap] = await Promise.all([
        loader.getReleaseSnapshot(targetReleaseId),
        loader.getLiveCoupons(pointer.id, uid),
      ]);

      const serverNow = Date.now();
      const ssrMarkup = renderToString(
        <PageRenderer
          schema={release.schemaSnapshot}
          serverNow={serverNow}
          mode="live"
          couponMap={couponMap}
        />,
      );

      const bootState: SsrBootState = {
        pageId: pointer.id,
        releaseId: release.id,
        slug,
        versionNum: release.versionNum,
        isGray,
        uid,
        serverNow,
        apiBase: CORE_API_BASE,
        schema: release.schemaSnapshot,
        couponMap,
      };

      const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>${escapeHtml(pointer.title)}</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #e2e8f0; }
    .debug-bar {
      max-width: 480px;
      margin: 0 auto;
      background: #0f172a;
      color: #e2e8f0;
      font-size: 11px;
      padding: 6px 12px;
      display: flex;
      justify-content: space-between;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
  </style>
</head>
<body>
  <div class="debug-bar">
    <span>v${release.versionNum} (${isGray ? `🟣灰度桶#${bucket}` : `🟢正式桶#${bucket}`})</span>
    <span>Cache: ${tier} · UID: ${escapeHtml(uid.slice(0, 12))}</span>
  </div>
  <div id="root">${ssrMarkup}</div>
  <script>window.__FLASH_SSR_STATE__ = ${safeJsonForInlineScript(bootState)};</script>
  <script src="/assets/client-entry.js" defer></script>
</body>
</html>`;

      return {
        html,
        tier,
        versionNum: release.versionNum,
        isGray,
        bucket,
      };
    };

    const timeoutGuard = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`SSR exceeded ${SSR_TIMEOUT_MS}ms budget`)), SSR_TIMEOUT_MS);
    });

    try {
      const result = await Promise.race([renderPipeline(), timeoutGuard]);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=1, stale-while-revalidate=5');
      res.setHeader('X-Render-Mode', 'ssr-live');
      res.setHeader('X-Cache-Tier', result.tier);
      res.setHeader('X-Release-Version', `v${result.versionNum}`);
      res.setHeader('X-Gray-Hit', `${result.isGray};bucket=${result.bucket}`);
      res.status(200).send(result.html);
    } catch (err) {
      // L3 终极容灾兜底：读取本地磁盘预渲染的纯静态 HTML 快照返回
      const fallbackPath = resolve(SNAPSHOT_DIR, `${slug}-latest.html`);
      if (existsSync(fallbackPath)) {
        const staticHtml = readFileSync(fallbackPath, 'utf-8');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('X-Render-Mode', 'fallback-static');
        res.setHeader(
          'X-Fallback-Reason',
          err instanceof Error ? err.message.slice(0, 80) : 'upstream_error',
        );
        res.status(200).send(staticHtml);
        return;
      }

      res.status(503).send('Campaign temporarily unavailable');
    }
  });

  return { app, loader };
}

const isMainEntry =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  createRenderServer().then(({ app }) => {
    app.listen(PORT, () => {
      console.log(`⚡ [render-engine] Multi-tier SSR & L3 fallback engine listening on http://localhost:${PORT}`);
    });
  });
}
