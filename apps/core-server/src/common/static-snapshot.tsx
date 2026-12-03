import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PageData } from '@flash/schema-protocol';
import { PageRenderer } from '@flash/ui-materials';
import React from 'react';
import { renderToString } from 'react-dom/server';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const SNAPSHOT_DIR = resolve(__dirname, '../../../../storage/snapshots');

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * L3 预渲染纯静态 HTML 容灾快照生成器（核心壁垒模块 2.3）：
 * 每次发布版本快照或回滚切换主版本时，提前把完整页面渲染成零外部数据源依赖的纯静态 HTML 落盘。
 * 当线上出现 MySQL/Redis 宕机或 SSR 超时（>800ms）时，SSR 网关直接读取该静态文件兜底响应，杜绝大促白屏！
 */
export function writeStaticHtmlSnapshot(params: {
  slug: string;
  versionNum: number;
  schema: PageData;
  isActivePrimary: boolean;
}): string {
  mkdirSync(SNAPSHOT_DIR, { recursive: true });

  const rootNode = params.schema.nodes[params.schema.rootId];
  const title =
    rootNode && rootNode.type === 'PageRoot' ? rootNode.props.title : params.slug;

  const markup = renderToString(
    <PageRenderer schema={params.schema} serverNow={Date.now()} mode="live" />,
  );

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>${escapeHtml(title)} (容灾静态快照)</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #f1f5f9; }
    .fallback-banner {
      max-width: 480px;
      margin: 0 auto;
      background: #fffbeb;
      color: #b45309;
      font-size: 12px;
      padding: 6px 12px;
      text-align: center;
      border-bottom: 1px solid #fde68a;
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    }
  </style>
</head>
<body>
  <div class="fallback-banner">⚡ 当前处于高可用 L3 静态快照容灾降级模式 (v${params.versionNum})</div>
  <div id="root">${markup}</div>
</body>
</html>`;

  const versionFileName = `${params.slug}-v${params.versionNum}.html`;
  const versionFullPath = resolve(SNAPSHOT_DIR, versionFileName);
  writeFileSync(versionFullPath, html, 'utf-8');

  if (params.isActivePrimary) {
    const latestFullPath = resolve(SNAPSHOT_DIR, `${params.slug}-latest.html`);
    writeFileSync(latestFullPath, html, 'utf-8');
  }

  return `storage/snapshots/${versionFileName}`;
}
