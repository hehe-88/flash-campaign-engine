import {
  CodingJobProgressEventSchema,
  PageReleaseSnapshotSchema,
  collectDesignMaterialTypes,
  type CodingJobProgressEvent,
  type PageReleaseSnapshot,
  type RemoteMaterialMeta,
  type WirePageData,
} from '@flash/schema-protocol';
import { ensureRemoteMaterialsLoaded, type RemoteMaterialLoadError } from '@flash/ui-materials';

function defaultApiBase(): string {
  const envBase = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE;
  return (envBase || 'http://localhost:4000/api').replace(/\/$/, '');
}

function buildAuthHeaders(): Record<string, string> {
  const token =
    typeof window !== 'undefined' ? window.localStorage.getItem('flash_auth_token') : null;
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

/**
 * 向 core-server 批量解析页面引用的远程组件 CDN 元数据
 */
export async function resolveRemoteMaterialsFromApi(
  types: string[],
  apiBase = defaultApiBase(),
): Promise<Record<string, RemoteMaterialMeta>> {
  const unique = [...new Set(types)].filter((t) => t.startsWith('design.'));
  if (unique.length === 0) return {};

  const res = await fetch(`${apiBase}/design/materials/resolve`, {
    method: 'POST',
    headers: buildAuthHeaders(),
    body: JSON.stringify({ types: unique }),
  });
  if (!res.ok) {
    throw new Error(`批量解析远程组件失败 (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { materials?: Record<string, RemoteMaterialMeta> };
  return data.materials ?? {};
}

/**
 * 扫描页面 Schema 中的远程组件并按需动态加载注册到本地 materialRegistry
 */
export async function syncPageRemoteMaterials(
  schema: WirePageData,
  apiBase = defaultApiBase(),
): Promise<{
  loaded: string[];
  failed: RemoteMaterialLoadError[];
  resolvedMetas: Record<string, RemoteMaterialMeta>;
}> {
  const types = collectDesignMaterialTypes(schema);
  let resolvedMetas: Record<string, RemoteMaterialMeta> = {};
  const result = await ensureRemoteMaterialsLoaded(types, async (missing) => {
    resolvedMetas = await resolveRemoteMaterialsFromApi(missing, apiBase);
    return resolvedMetas;
  });
  return { ...result, resolvedMetas };
}

/**
 * 订阅 Coding Agent 异步任务 SSE 进度流
 */
export function subscribeCodingJobProgress(
  eventsPathOrUrl: string,
  handlers: {
    onEvent: (event: CodingJobProgressEvent) => void;
    onError?: (err: string) => void;
  },
  apiBase = defaultApiBase(),
): () => void {
  const url = eventsPathOrUrl.startsWith('http')
    ? eventsPathOrUrl
    : `${apiBase.replace(/\/api$/, '')}${eventsPathOrUrl}`;
  const es = new EventSource(url);

  es.onmessage = (ev) => {
    try {
      const parsed = CodingJobProgressEventSchema.parse(JSON.parse(ev.data));
      handlers.onEvent(parsed);
      if (parsed.status === 'succeeded' || parsed.status === 'failed') {
        es.close();
      }
    } catch (err) {
      handlers.onError?.(err instanceof Error ? err.message : '无法解析 SSE 事件');
    }
  };

  es.onerror = () => {
    handlers.onError?.('SSE 连接中断');
    es.close();
  };

  return () => es.close();
}

/**
 * 发布页面不可变快照（锁定所有组件版本与 CDN 哈希）
 */
export async function publishPageSnapshot(
  slug: string,
  apiBase = defaultApiBase(),
): Promise<PageReleaseSnapshot> {
  const res = await fetch(`${apiBase}/pages/${encodeURIComponent(slug)}/publish`, {
    method: 'POST',
    headers: buildAuthHeaders(),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const detail =
      body && typeof body === 'object' && 'message' in body
        ? String((body as { message: unknown }).message)
        : `HTTP ${res.status}`;
    throw new Error(`发布页面快照失败：${detail}`);
  }
  return PageReleaseSnapshotSchema.parse(body);
}

/**
 * 路径 B：一键触发高复用组件 GitOps 自动提 PR
 */
export async function triggerMaterialGitPr(
  versionId: string,
  apiBase = defaultApiBase(),
): Promise<{ mode: 'live' | 'dry-run'; branch: string; filePath: string; prUrl?: string }> {
  const res = await fetch(
    `${apiBase}/design/materials/${encodeURIComponent(versionId)}/git-pr`,
    {
      method: 'POST',
      headers: buildAuthHeaders(),
    },
  );
  if (!res.ok) {
    throw new Error(`触发 Git PR 沉淀失败 (HTTP ${res.status})`);
  }
  return (await res.json()) as {
    mode: 'live' | 'dry-run';
    branch: string;
    filePath: string;
    prUrl?: string;
  };
}
