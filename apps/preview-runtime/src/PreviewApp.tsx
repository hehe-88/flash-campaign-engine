import React, { useEffect, useMemo, useState } from 'react';
import {
  PageReleaseSnapshotSchema,
  PreviewSandboxMessageSchema,
  collectDesignMaterialTypes,
  type PageData,
  type PageReleaseSnapshot,
  type PreviewSandboxMessage,
  type RemoteMaterialMeta,
  type WirePageData,
} from '@flash/schema-protocol';
import { PageRenderer, ensureRemoteMaterialsLoaded } from '@flash/ui-materials';

export interface PreviewAppProps {
  allowedStudioOrigin?: string;
  apiBase?: string;
}

function getLiveSlugFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  const match = /^\/live\/([a-zA-Z0-9_-]+)/.exec(window.location.pathname);
  return match?.[1] ?? null;
}

/**
 * 独立子域名预览与 C 端渲染运行时：
 * 1. /canvas（默认）：运行于 <iframe sandbox="allow-scripts" />，与主后台仅通过严格校验 origin 的 postMessage 通信
 * 2. /live/:slug：读取不可变 PageRelease 快照，按锁定 CDN 哈希校验并渲染线上活动页
 */
export function PreviewApp({ allowedStudioOrigin, apiBase }: PreviewAppProps) {
  const studioOrigin = useMemo(
    () =>
      allowedStudioOrigin ??
      ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_STUDIO_ORIGIN || '*'),
    [allowedStudioOrigin],
  );
  const coreApiBase = useMemo(
    () =>
      (
        apiBase ??
        ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE ||
          'http://localhost:4000/api')
      ).replace(/\/$/, ''),
    [apiBase],
  );

  const liveSlug = getLiveSlugFromLocation();

  const [pageSchema, setPageSchema] = useState<WirePageData | null>(null);
  const [mode, setMode] = useState<'canvas' | 'live'>(liveSlug ? 'live' : 'canvas');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  const [loadErrors, setLoadErrors] = useState<Array<{ type: string; error: string }>>([]);
  const [liveError, setLiveError] = useState<string | null>(null);

  // 模式 A：C 端不可变发布页 (/live/:slug)
  useEffect(() => {
    if (!liveSlug) return;
    let cancelled = false;

    void (async () => {
      try {
        const res = await fetch(`${coreApiBase}/pages/${encodeURIComponent(liveSlug)}/live`);
        if (!res.ok) {
          throw new Error(`活动页未发布或不存在 (HTTP ${res.status})`);
        }
        const snapshot: PageReleaseSnapshot = PageReleaseSnapshotSchema.parse(await res.json());
        const types = collectDesignMaterialTypes(snapshot.schemaSnapshot);
        const lockMetas: Record<string, RemoteMaterialMeta> = {};
        for (const [type, lock] of Object.entries(snapshot.materialsLock)) {
          if (!lock.manifest) continue;
          lockMetas[type] = {
            type,
            componentKey: lock.manifest.key,
            version: lock.version,
            status: 'published',
            manifest: lock.manifest,
            bundleUrl: lock.bundleUrl,
            bundleIntegrity: lock.integrity,
          };
        }
        const loaded = await ensureRemoteMaterialsLoaded(types, async () => lockMetas, {
          verifyIntegrity: true,
        });
        if (cancelled) return;
        setLoadErrors(loaded.failed);
        setPageSchema(snapshot.schemaSnapshot);
        setMode('live');
        setRenderTick((v) => v + 1);
      } catch (err) {
        if (!cancelled) {
          setLiveError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [liveSlug, coreApiBase]);

  // 模式 B：Studio 隔离预览沙箱 (/canvas)
  useEffect(() => {
    if (liveSlug) return;

    const postToParent = (msg: PreviewSandboxMessage) => {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(msg, studioOrigin);
      }
    };

    const handleMessage = (event: MessageEvent) => {
      if (studioOrigin !== '*' && event.origin !== studioOrigin) return;
      const parsed = PreviewSandboxMessageSchema.safeParse(event.data);
      if (!parsed.success || parsed.data.kind !== 'SYNC_PAGE_STATE') return;

      const msg = parsed.data;
      setMode(msg.mode);
      setSelectedNodeId(msg.selectedNodeId ?? null);
      setPageSchema(msg.pageSchema);

      const types = collectDesignMaterialTypes(msg.pageSchema);
      void ensureRemoteMaterialsLoaded(types, async () => msg.remoteMaterials).then((res) => {
        setLoadErrors(res.failed);
        setRenderTick((v) => v + 1);
        for (const fail of res.failed) {
          postToParent({
            protocol: 'flash-preview/v1',
            kind: 'MATERIAL_LOAD_ERROR',
            materialType: fail.type,
            message: fail.error,
          });
        }
      });
    };

    window.addEventListener('message', handleMessage);
    postToParent({ protocol: 'flash-preview/v1', kind: 'PREVIEW_READY' });
    return () => window.removeEventListener('message', handleMessage);
  }, [liveSlug, studioOrigin]);

  if (liveError) {
    return (
      <div style={{ padding: 24, color: '#b91c1c', fontFamily: 'sans-serif', fontSize: 14 }}>
        {liveError}
      </div>
    );
  }

  if (!pageSchema) {
    return (
      <div style={{ padding: 24, color: '#64748b', fontFamily: 'sans-serif', fontSize: 13 }}>
        {liveSlug ? '正在加载活动页快照与远程组件...' : '预览沙箱已就绪，等待工作台同步 Schema...'}
      </div>
    );
  }

  return (
    <div data-preview-tick={renderTick}>
      {mode === 'canvas' && loadErrors.length > 0 && (
        <div
          style={{
            margin: 8,
            padding: '8px 12px',
            borderRadius: 8,
            background: '#fef2f2',
            border: '1px solid #fecaca',
            color: '#991b1b',
            fontSize: 12,
          }}
        >
          {loadErrors.map((e) => `远程组件加载失败 (${e.type}): ${e.error}`).join('；')}
        </div>
      )}
      <PageRenderer
        schema={pageSchema as unknown as PageData}
        mode={mode}
        selectedNodeId={selectedNodeId}
        onSelectNode={(nodeId) => {
          setSelectedNodeId(nodeId);
          if (!liveSlug && window.parent && window.parent !== window) {
            const out: PreviewSandboxMessage = {
              protocol: 'flash-preview/v1',
              kind: 'NODE_SELECTED',
              nodeId,
            };
            window.parent.postMessage(out, studioOrigin);
          }
        }}
      />
    </div>
  );
}
