import React from 'react';
import {
  materialRegistry,
  parseDesignMaterialType,
  type RemoteMaterialMeta,
} from '@flash/schema-protocol';
import { registerMaterialRenderer } from '../PageRenderer.js';
import {
  installDesignDraft,
  installDesignRelease,
  type DesignRelease,
} from './renderers.js';

export interface RemoteMaterialModule {
  manifest?: unknown;
  createRelease?: (reactLib: typeof React) => DesignRelease;
  default?: DesignRelease;
}

export interface RemoteMaterialLoadError {
  type: string;
  bundleUrl?: string;
  error: string;
}

export interface EnsureRemoteMaterialsOptions {
  /**
   * 可选自定义模块导入器（用于测试或自定义 fetch+Blob/SRI 校验管道）
   */
  importer?: (bundleUrl: string, meta: RemoteMaterialMeta) => Promise<RemoteMaterialModule>;
  /**
   * 开启后会通过 fetch + SubtleCrypto 校验 sha256 integrity 再经 Blob URL 导入
   */
  verifyIntegrity?: boolean;
}

const loadedCache = new Map<string, Promise<void>>();

export function clearRemoteMaterialCache(): void {
  loadedCache.clear();
}

async function computeSha256Base64(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  if (globalThis.crypto?.subtle) {
    const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', data);
    const bytes = new Uint8Array(hashBuf);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]!);
    }
    return `sha256-${btoa(binary)}`;
  }
  const { createHash } = await import('node:crypto');
  return `sha256-${createHash('sha256').update(data).digest('base64')}`;
}

async function defaultImportRemoteModule(
  bundleUrl: string,
  meta: RemoteMaterialMeta,
  verifyIntegrity: boolean,
): Promise<RemoteMaterialModule> {
  if (verifyIntegrity && typeof fetch === 'function' && typeof URL.createObjectURL === 'function') {
    const res = await fetch(bundleUrl, { mode: 'cors' });
    if (!res.ok) {
      throw new Error(`拉取远程组件失败 (HTTP ${res.status}): ${bundleUrl}`);
    }
    const source = await res.text();
    const actualIntegrity = await computeSha256Base64(source);
    if (meta.bundleIntegrity && actualIntegrity !== meta.bundleIntegrity) {
      throw new Error(
        `远程组件完整性校验失败 (${meta.type}): expected ${meta.bundleIntegrity}, got ${actualIntegrity}`,
      );
    }
    const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    try {
      return (await import(/* @vite-ignore */ blobUrl)) as RemoteMaterialModule;
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  return (await import(/* @vite-ignore */ bundleUrl)) as RemoteMaterialModule;
}

export function registerRemoteMaterialModule(
  meta: RemoteMaterialMeta,
  mod: RemoteMaterialModule,
): void {
  const release: DesignRelease | undefined =
    typeof mod.createRelease === 'function'
      ? mod.createRelease(React)
      : mod.default;

  if (!release || typeof release.render !== 'function') {
    throw new Error(`远程组件模块 ${meta.type} 缺少有效的 createRelease(React) 或 default 导出`);
  }

  const parsed = parseDesignMaterialType(meta.type);
  if (meta.status === 'draft' || parsed?.kind === 'draft') {
    const draftTag = meta.draftTag ?? (parsed?.kind === 'draft' ? parsed.draftTag : 'dev');
    installDesignDraft(release, registerMaterialRenderer, draftTag);
  } else {
    installDesignRelease(release, registerMaterialRenderer);
  }
}

/**
 * 批量按需加载页面引用的远程 ESM 组件（支持并发去重、缓存、单组件容错隔离）
 */
export async function ensureRemoteMaterialsLoaded(
  materialTypes: string[],
  resolver: (missingTypes: string[]) => Promise<Record<string, RemoteMaterialMeta>>,
  options: EnsureRemoteMaterialsOptions = {},
): Promise<{ loaded: string[]; failed: RemoteMaterialLoadError[] }> {
  const missing = [...new Set(materialTypes)].filter(
    (type) => type.startsWith('design.') && !materialRegistry.has(type),
  );
  if (missing.length === 0) {
    return { loaded: [], failed: [] };
  }

  const metas = await resolver(missing);
  const loaded: string[] = [];
  const failed: RemoteMaterialLoadError[] = [];
  const importer =
    options.importer ??
    ((url, meta) => defaultImportRemoteModule(url, meta, Boolean(options.verifyIntegrity)));

  await Promise.all(
    missing.map(async (type) => {
      const meta = metas[type];
      if (!meta) {
        failed.push({ type, error: `物料注册中心未找到组件元数据: ${type}` });
        return;
      }

      const cacheKey = `${type}::${meta.bundleUrl}`;
      let pending = loadedCache.get(cacheKey);
      if (!pending) {
        pending = (async () => {
          const mod = await importer(meta.bundleUrl, meta);
          registerRemoteMaterialModule(meta, mod);
        })();
        loadedCache.set(cacheKey, pending);
      }

      try {
        await pending;
        loaded.push(type);
      } catch (err) {
        loadedCache.delete(cacheKey);
        failed.push({
          type,
          bundleUrl: meta.bundleUrl,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }),
  );

  return { loaded, failed };
}
