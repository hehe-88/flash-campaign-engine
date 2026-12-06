import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useStore } from 'zustand';
import {
  PageSchema,
  buildDevWorkPlanFromAnalysis,
  codingGenerationResultSchema,
  designAnalysisSchema,
  designFrameSchema,
  draftFromDesign,
  matchPublished,
  materialRegistry,
  readFigmaFrame,
  taskForLayer,
  z,
  type CodingGenerationResult,
  type ComponentNode,
  type ComponentTask,
  type DesignAnalysis,
  type DesignContract,
  type DesignFrame,
  type PageData,
  type RecognizedComponent,
  type RecognizedComponentStatus,
  type RemoteMaterialMeta,
  type SuggestedMaterial,
  type WirePageData,
} from '@flash/schema-protocol';
import {
  PageRenderer,
  getDesignContracts,
  getDesignDrafts,
  type CanvasComponentHighlight,
} from '@flash/ui-materials';
import './dev-drafts.js';
import {
  getDevDraftErrors,
  getDevDraftFilePath,
  getDevDraftsRevision,
  subscribeDevDrafts,
} from './dev-drafts-bus.js';
import sample from '../../../../examples/design/frame.json';
import { createEditorStore } from '../store/editor-store.js';
import { SchemaFormInspector } from '../workbench/SchemaFormInspector.js';
import { fillDesignGap, insertDesignDraft, replaceNodesWithContract } from './flow.js';
import { DesignEvalDashboard } from './DesignEvaluation.js';
import { PreviewSandboxFrame } from './PreviewSandboxFrame.js';
import { syncPageRemoteMaterials } from './remote-runtime.js';
import './design.css';

type WorkspaceTab = 'agents' | 'verify' | 'evals';

interface WorkspaceMeta {
  nodeNames: Record<string, string>;
  analysis: DesignAnalysis | null;
  frame: DesignFrame | null;
  requirementsById: Record<string, string>;
  prdContext?: string;
  disabledModIds?: Record<string, string[]>;
}

interface PageListItem {
  id: string;
  slug: string;
  title: string;
  componentCount: number;
  updatedAt: string;
}

interface ServerPageResponse {
  id: string;
  slug: string;
  title: string;
  draftSchema: unknown;
  designMeta?: unknown;
}

const EMPTY_META: WorkspaceMeta = {
  nodeNames: {},
  analysis: null,
  frame: null,
  requirementsById: {},
  prdContext: '',
  disabledModIds: {},
};

function parseServerMeta(raw: unknown): WorkspaceMeta {
  if (!raw || typeof raw !== 'object') return EMPTY_META;
  const parsed = raw as Partial<WorkspaceMeta>;
  const analysis = parsed.analysis ? designAnalysisSchema.safeParse(parsed.analysis) : null;
  const frame = parsed.frame ? designFrameSchema.safeParse(parsed.frame) : null;
  return {
    nodeNames: parsed.nodeNames && typeof parsed.nodeNames === 'object' ? parsed.nodeNames : {},
    analysis: analysis?.success ? analysis.data : null,
    frame: frame?.success ? frame.data : null,
    requirementsById:
      parsed.requirementsById && typeof parsed.requirementsById === 'object'
        ? parsed.requirementsById
        : {},
    prdContext: typeof parsed.prdContext === 'string' ? parsed.prdContext : '',
    disabledModIds:
      parsed.disabledModIds && typeof parsed.disabledModIds === 'object'
        ? parsed.disabledModIds
        : {},
  };
}

function downloadJson(filename: string, payload: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const envObj = (import.meta as unknown as { env?: Record<string, string> }).env;
const api = envObj?.VITE_API_BASE ?? 'http://localhost:4000/api';

async function requestJson<T = unknown>(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  const token =
    typeof window !== 'undefined' ? window.localStorage.getItem('flash_auth_token') : null;
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(api + path, {
    method: init?.method ?? 'GET',
    headers: Object.keys(headers).length ? headers : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(String(data.message ?? `请求失败（HTTP ${res.status}）`));
  return data as T;
}

async function shrinkDataUrl(src: string, targetW?: number, targetH?: number): Promise<string> {
  if (!src.startsWith('data:image/') || src.startsWith('data:image/svg+xml') || src.length < 48_000)
    return src;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxW = Math.min(840, Math.max(240, (targetW ?? 420) * 2));
        const maxH = Math.min(840, Math.max(240, (targetH ?? 420) * 2));
        const scale = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(src);
        ctx.drawImage(img, 0, 0, w, h);
        const compressed = canvas.toDataURL('image/jpeg', 0.84);
        resolve(compressed.length < src.length ? compressed : src);
      } catch {
        resolve(src);
      }
    };
    img.onerror = () => resolve(src);
    img.src = src;
  });
}

async function uploadInlineImage(dataUrl: string): Promise<string> {
  const res = await requestJson<{ url: string }>('/assets/upload', {
    method: 'POST',
    body: { dataUrl },
  });
  return res.url;
}

async function uploadFrameAssetsLocally(frame: DesignFrame): Promise<DesignFrame> {
  const cache = new Map<string, Promise<string>>();
  const resolveUrl = async (raw: string, w?: number, h?: number): Promise<string> => {
    if (!raw.startsWith('data:image/')) return raw;
    const optimized = await shrinkDataUrl(raw, w, h);
    let pending = cache.get(optimized);
    if (!pending) {
      pending = uploadInlineImage(optimized);
      cache.set(optimized, pending);
    }
    return pending;
  };

  const layers = await Promise.all(
    frame.layers.map(async (layer) => {
      let next = layer;
      if (layer.image?.src.startsWith('data:image/')) {
        const url = await resolveUrl(layer.image.src, layer.image.width, layer.image.height);
        next = { ...next, image: { ...layer.image, src: url } };
      }
      if (layer.stack?.backgroundImage?.startsWith('data:image/')) {
        const url = await resolveUrl(
          layer.stack.backgroundImage,
          layer.stack.width ?? 420,
          layer.stack.minHeight ?? 300,
        );
        next = { ...next, stack: { ...layer.stack, backgroundImage: url } };
      }
      return next;
    }),
  );
  return { ...frame, layers };
}

function stripInlineAssets(frame: DesignFrame): DesignFrame {
  return {
    ...frame,
    layers: frame.layers.map((layer) => ({
      ...layer,
      ...(layer.image && layer.image.src.startsWith('data:image/')
        ? { image: { ...layer.image, src: 'https://inline.local/asset' } }
        : {}),
      ...(layer.stack?.backgroundImage?.startsWith('data:image/')
        ? { stack: { ...layer.stack, backgroundImage: 'https://inline.local/asset' } }
        : {}),
    })),
  };
}

function buildNodeNames(frame: DesignFrame): Record<string, string> {
  const map: Record<string, string> = {};
  for (const layer of frame.layers) {
    const id = 'fig:' + encodeURIComponent(frame.fileKey) + ':' + encodeURIComponent(layer.id);
    map[id] = layer.name;
  }
  return map;
}

function readExport(raw: unknown, fileName?: string) {
  const wrapped = z
    .object({
      fileKey: z.string().min(1).optional(),
      nodes: z.record(z.unknown()),
      images: z.record(z.string()).optional(),
    })
    .safeParse(raw);
  if (wrapped.success) {
    const file = wrapped.data;
    const entries = Object.entries(file.nodes).filter(([, n]) => n);
    if (entries.length !== 1) throw new Error('请导入只包含一个 Frame 的 nodes 响应');
    if (!file.fileKey) throw new Error('请在导入的 JSON 顶层补充 fileKey');
    return readFigmaFrame(file.fileKey, entries[0]![1], file.images);
  }
  const direct = z
    .object({
      id: z.string().min(1),
      type: z.string().min(1),
      fileKey: z.string().min(1).optional(),
    })
    .passthrough()
    .safeParse(raw);
  if (direct.success) {
    const derivedKey =
      direct.data.fileKey ||
      fileName?.replace(/\.json$/i, '').replace(/[^a-zA-Z0-9_-]/g, '') ||
      'local-' + direct.data.id.replace(/[^a-zA-Z0-9_-]/g, '-');
    return readFigmaFrame(derivedKey, direct.data);
  }
  throw new Error('不支持的设计稿 JSON 格式（请导入 Figma nodes 响应或节点导出 JSON）');
}

function displayNameForNode(
  node: ComponentNode,
  nodeNames: Record<string, string>,
  compByCanvasId: Map<string, RecognizedComponent>,
): string {
  const comp = compByCanvasId.get(node.id);
  if (comp) return comp.title;
  if (nodeNames[node.id]) return nodeNames[node.id]!;
  if (node.type === 'DesignText' && typeof node.props.text === 'string') {
    const t = node.props.text.trim();
    if (t) return t.length > 18 ? t.slice(0, 18) + '…' : t;
  }
  if (node.type === 'DesignImage' && typeof node.props.alt === 'string' && node.props.alt)
    return node.props.alt;
  if (node.type === 'PageRoot' && typeof node.props.title === 'string') return node.props.title;
  return materialRegistry.get(node.type)?.title ?? node.type;
}

const PROP_TYPE_LABEL: Record<string, string> = {
  text: '文本',
  image: '图片',
  color: '颜色',
  number: '数字',
  boolean: '开关',
  list: '列表',
};

const CATEGORY_LABEL: Record<string, string> = {
  navigation: '导航',
  interactive: '交互',
  business: '业务',
  layout: '布局',
};

function componentKind(comp: RecognizedComponent): string {
  const cat = CATEGORY_LABEL[comp.category] ?? '组件';
  if (comp.status === 'reuse_direct' && comp.matchedMaterialType) {
    return `${cat}，直接复用 ${comp.matchedMaterialType}`;
  }
  if (comp.status === 'modify_existing' && comp.matchedMaterialType) {
    return `${cat}，改造 ${comp.matchedMaterialType}`;
  }
  if (comp.status === 'static_layout') return `${cat}，静态展示`;
  return `${cat}组件`;
}

function getAncestorChain(schema: PageData, nodeId: string | null): ComponentNode[] {
  if (!nodeId) return [];
  const chain: ComponentNode[] = [];
  const visited = new Set<string>();
  let cur: string | null = nodeId;
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    const n: ComponentNode | undefined = schema.nodes[cur];
    if (!n) break;
    chain.unshift(n);
    cur = n.parentId;
  }
  return chain;
}

function sanitizeComponentKey(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9]/g, '');
  if (!cleaned) return 'CustomWidget';
  return /^[A-Z]/.test(cleaned) ? cleaned.slice(0, 64) : ('C' + cleaned).slice(0, 64);
}

const MOD_KIND_LABEL: Record<string, string> = {
  add_prop: '新增字段',
  update_style: '样式调整',
  add_variant: '新增状态',
  add_interaction: '交互改动',
};

function buildTaskForRecognized(
  comp: RecognizedComponent,
  frame: DesignFrame | null,
  requirementText: string,
  disabledModIds: string[] = [],
): ComponentTask {
  const byId = frame ? new Map(frame.layers.map((l) => [l.id, l])) : null;
  const layer = byId?.get(comp.id);
  const base = frame && byId && layer ? taskForLayer(frame.fileKey, layer, byId) : null;
  const componentName = sanitizeComponentKey(comp.componentName);
  const fileKey = frame?.fileKey ?? 'local';
  const matchKey = comp.reusableGroup
    ? `${fileKey}:group:${comp.reusableGroup}`
    : base?.matchKey ?? `${fileKey}:node:${comp.id}`;
  const isModify = comp.status === 'modify_existing' && Boolean(comp.matchedMaterialType);
  const activeMods = (comp.modifications ?? []).filter((m) => !disabledModIds.includes(m.id));
  return {
    fileKey,
    nodeId: comp.id,
    matchKey,
    name: comp.title,
    componentName,
    reusableGroup: comp.reusableGroup,
    action: isModify ? 'modify_existing' : 'create_new',
    ...(isModify ? { baseMaterialType: comp.matchedMaterialType, modifications: activeMods } : {}),
    texts: base?.texts ?? comp.props.map((p) => p.sample).filter(Boolean),
    properties: base?.properties ?? {},
    requirement: requirementText || comp.interaction || comp.reason,
    suggestedProps: comp.props,
    layers: base?.layers ?? [],
  };
}

function syncUrlSlug(slug: string | null) {
  const url = new URL(window.location.href);
  if (slug) url.searchParams.set('session', slug);
  else url.searchParams.delete('session');
  window.history.replaceState({}, '', url.toString());
}

export function DesignWorkspace() {
  const [store] = useState(() => createEditorStore());
  const schema = useStore(store, (s) => s.schema);
  const selectedId = useStore(store, (s) => s.selectedNodeId);
  const undoCount = useStore(store, (s) => s.undoStack.length);
  const redoCount = useStore(store, (s) => s.redoStack.length);

  const [pages, setPages] = useState<PageListItem[]>([]);
  const [currentSlug, setCurrentSlug] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadingPages, setLoadingPages] = useState(true);
  const [pagesModalOpen, setPagesModalOpen] = useState(false);

  const [meta, setMeta] = useState<WorkspaceMeta>(EMPTY_META);
  const [tab, setTab] = useState<WorkspaceTab>('agents');
  const [canvasLiveMode, setCanvasLiveMode] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [link, setLink] = useState('');
  const [autoAnalyze, setAutoAnalyze] = useState(true);
  const [useModelMatch, setUseModelMatch] = useState(false);
  const [busy, setBusy] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [workPlanOpen, setWorkPlanOpen] = useState(false);
  const [batchGenerating, setBatchGenerating] = useState(false);
  const [generatingKey, setGeneratingKey] = useState<string | null>(null);
  const [publishingKey, setPublishingKey] = useState<string | null>(null);
  const [codingResults, setCodingResults] = useState<Record<string, CodingGenerationResult>>({});
  const [notice, setNotice] = useState('');
  const [previewRefUrl, setPreviewRefUrl] = useState<string | undefined>(undefined);
  const [remoteMaterials, setRemoteMaterials] = useState<Record<string, RemoteMaterialMeta>>({});
  const [remoteTick, setRemoteTick] = useState(0);
  const previewSandboxOrigin =
    (import.meta as unknown as { env?: Record<string, string> }).env
      ?.VITE_PREVIEW_SANDBOX_ORIGIN || '';

  const suppressDirtyRef = useRef(false);

  const builtinCatalog = useMemo(
    () =>
      materialRegistry
        .exportCatalogForAgent()
        .filter((c) => !c.type.startsWith('Design') && !c.type.startsWith('design.') && c.type !== 'PageRoot'),
    [],
  );

  async function refreshPageList(): Promise<PageListItem[]> {
    const list = await requestJson<PageListItem[]>('/pages');
    setPages(list);
    return list;
  }

  async function openServerPage(slug: string) {
    setBusy(true);
    setNotice(`正在加载本地会话「${slug}」…`);
    try {
      const data = await requestJson<ServerPageResponse>(`/pages/${encodeURIComponent(slug)}`);
      try {
        const synced = await syncPageRemoteMaterials(data.draftSchema as WirePageData);
        if (Object.keys(synced.resolvedMetas).length > 0) {
          setRemoteMaterials((prev) => ({ ...prev, ...synced.resolvedMetas }));
          setRemoteTick((v) => v + 1);
        }
      } catch {
        // 本地离线模式或无远程物料时静默降级
      }
      const parsedSchema = PageSchema.parse(data.draftSchema);
      const parsedMeta = parseServerMeta(data.designMeta);
      suppressDirtyRef.current = true;
      store.getState().loadSchema(parsedSchema);
      suppressDirtyRef.current = false;

      const firstComp = parsedMeta.analysis?.components[0]?.canvasNodeId;
      const firstGap = Object.values(parsedSchema.nodes).find((n) => n.type === 'DesignGap')?.id;
      const firstChild = parsedSchema.nodes[parsedSchema.rootId]?.childrenIds[0] ?? null;
      store.getState().selectNode(firstComp ?? firstGap ?? firstChild);

      setCurrentSlug(data.slug);
      setMeta(parsedMeta);
      setDirty(false);
      setPagesModalOpen(false);
      setTab('agents');
      syncUrlSlug(data.slug);
      setNotice(`已打开「${data.title}」。`);
    } catch (err) {
      setNotice('加载会话失败：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const list = await refreshPageList();
        if (!active) return;
        const requestedSlug = new URLSearchParams(window.location.search).get('session');
        const target =
          (requestedSlug && list.find((p) => p.slug === requestedSlug)?.slug) ||
          list[0]?.slug ||
          null;
        if (target) await openServerPage(target);
      } catch (err) {
        if (active) {
          setNotice(
            '无法连接本地 core-server（http://localhost:4000）：' +
              (err instanceof Error ? err.message : String(err)),
          );
        }
      } finally {
        if (active) setLoadingPages(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(
    () =>
      store.subscribe((state, previous) => {
        if (state.schema === previous.schema || suppressDirtyRef.current) return;
        setDirty(true);
      }),
    [store],
  );

  async function persistCurrentDraft(
    override?: { slug?: string; schema?: PageData; meta?: WorkspaceMeta },
  ): Promise<string | null> {
    const slug = override?.slug ?? currentSlug;
    const nextSchema = override?.schema ?? store.getState().schema;
    const nextMeta = override?.meta ?? meta;
    setSaving(true);
    try {
      if (slug) {
        await requestJson(`/pages/${encodeURIComponent(slug)}/draft`, {
          method: 'PUT',
          body: { schema: nextSchema, designMeta: nextMeta },
        });
        setDirty(false);
        void refreshPageList();
        return slug;
      }
      const created = await requestJson<ServerPageResponse>('/pages', {
        method: 'POST',
        body: { schema: nextSchema, designMeta: nextMeta },
      });
      setCurrentSlug(created.slug);
      setDirty(false);
      syncUrlSlug(created.slug);
      void refreshPageList();
      return created.slug;
    } finally {
      setSaving(false);
    }
  }

  const draftRevision = useSyncExternalStore(subscribeDevDrafts, getDevDraftsRevision);
  const publishedCatalog = getDesignContracts();
  const drafts = useMemo(() => {
    void draftRevision;
    return getDesignDrafts();
  }, [draftRevision]);
  const draftErrors = useMemo(() => {
    void draftRevision;
    return getDevDraftErrors();
  }, [draftRevision]);

  const compByCanvasId = useMemo(() => {
    const map = new Map<string, RecognizedComponent>();
    for (const c of meta.analysis?.components ?? []) map.set(c.canvasNodeId, c);
    return map;
  }, [meta.analysis]);

  const groupMembers = useMemo(() => {
    const groups = new Map<string, RecognizedComponent[]>();
    for (const c of meta.analysis?.components ?? []) {
      const key = c.reusableGroup || c.componentName;
      const list = groups.get(key) ?? [];
      list.push(c);
      groups.set(key, list);
    }
    return groups;
  }, [meta.analysis]);

  const publishedForComp = useMemo(() => {
    const map = new Map<string, DesignContract>();
    for (const c of meta.analysis?.components ?? []) {
      const t = buildTaskForRecognized(c, meta.frame, '');
      const matched = matchPublished(t, publishedCatalog);
      if (matched) map.set(c.canvasNodeId, matched);
    }
    return map;
  }, [meta.analysis, meta.frame, publishedCatalog]);

  const draftForComp = useMemo(() => {
    const map = new Map<string, DesignContract>();
    for (const c of meta.analysis?.components ?? []) {
      const t = buildTaskForRecognized(c, meta.frame, '');
      const matched = matchPublished(t, drafts);
      if (matched) map.set(c.canvasNodeId, matched);
    }
    return map;
  }, [meta.analysis, meta.frame, drafts]);

  const nodeLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const n of Object.values(schema.nodes)) {
      if (n.type === 'PageRoot') continue;
      labels[n.id] = displayNameForNode(n, meta.nodeNames, compByCanvasId);
    }
    return labels;
  }, [schema.nodes, meta.nodeNames, compByCanvasId]);

  const componentHighlights = useMemo(() => {
    if (tab !== 'agents' || canvasLiveMode || !meta.analysis) return undefined;
    const map: Record<string, CanvasComponentHighlight> = {};
    for (const c of meta.analysis.components) {
      if (!schema.nodes[c.canvasNodeId]) continue;
      const isPublished = publishedForComp.has(c.canvasNodeId);
      const alreadyUpgraded = schema.nodes[c.canvasNodeId]?.type.startsWith('design.');
      map[c.canvasNodeId] = {
        title: c.title,
        status: isPublished || alreadyUpgraded ? 'reuse_direct' : c.status,
      };
    }
    return map;
  }, [tab, canvasLiveMode, meta.analysis, schema.nodes, publishedForComp]);

  const node = selectedId ? schema.nodes[selectedId] : undefined;
  const chain = useMemo(() => getAncestorChain(schema, selectedId), [schema, selectedId]);
  const selectedComp = selectedId ? compByCanvasId.get(selectedId) : undefined;
  const enclosingComp = useMemo(() => {
    for (let i = chain.length - 1; i >= 0; i--) {
      const found = compByCanvasId.get(chain[i]!.id);
      if (found) return found;
    }
    return undefined;
  }, [chain, compByCanvasId]);

  const task = node?.type === 'DesignGap' ? (node.props.task as ComponentTask) : undefined;
  const gaps = Object.values(schema.nodes).filter((n) => n.type === 'DesignGap');
  const hasPage = Boolean(schema.nodes[schema.rootId]?.childrenIds.length);
  const pageTitle = hasPage
    ? String((schema.nodes[schema.rootId]!.props as { title: string }).title)
    : '设计稿';

  function findEnclosingComponentId(targetId: string): string | null {
    const ancestors = getAncestorChain(schema, targetId);
    for (let i = ancestors.length - 1; i >= 0; i--) {
      if (compByCanvasId.has(ancestors[i]!.id)) return ancestors[i]!.id;
    }
    return null;
  }

  function select(id: string, options?: { scroll?: boolean; raw?: boolean }) {
    const resolvedId =
      tab === 'agents' && !options?.raw ? (findEnclosingComponentId(id) ?? id) : id;
    store.getState().selectNode(resolvedId);
    if (options?.scroll) {
      requestAnimationFrame(() => {
        const el = document.querySelector(`[data-node-id="${CSS.escape(resolvedId)}"]`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  }

  async function runAgent1Analysis(
    targetFrame: DesignFrame,
    nextNames: Record<string, string>,
    targetSlug?: string | null,
  ) {
    setAnalyzing(true);
    setNotice('正在识别组件与对比组件库…');
    try {
      const lightweight = stripInlineAssets(targetFrame);
      const prdContext = meta.prdContext?.trim() || undefined;
      const raw = await requestJson('/design/analyze', {
        method: 'POST',
        body: prdContext ? { frame: lightweight, prdContext } : lightweight,
      });
      const result = designAnalysisSchema.parse(raw);
      const nextMeta: WorkspaceMeta = {
        nodeNames: nextNames,
        analysis: result,
        frame: lightweight,
        requirementsById: meta.requirementsById,
        prdContext: meta.prdContext ?? '',
        disabledModIds: {},
      };
      setMeta(nextMeta);
      if (result.components[0] && store.getState().schema.nodes[result.components[0].canvasNodeId]) {
        store.getState().selectNode(result.components[0].canvasNodeId);
      }
      setTab('agents');
      const slugToSave = targetSlug ?? currentSlug;
      if (slugToSave) {
        await persistCurrentDraft({
          slug: slugToSave,
          schema: store.getState().schema,
          meta: nextMeta,
        });
      }
      setNotice(`识别出 ${result.components.length} 个组件。`);
    } catch (err) {
      setNotice('识别失败：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setAnalyzing(false);
    }
  }

  async function importFrame(load: () => Promise<DesignFrame>) {
    if (busy) return;
    setBusy(true);
    setNotice('正在导入…');
    try {
      const rawFrame = await load();
      const frame = await uploadFrameAssetsLocally(rawFrame);
      const lightweight = stripInlineAssets(frame);
      const choices: Record<string, SuggestedMaterial> = useModelMatch
        ? await requestJson<Record<string, SuggestedMaterial>>('/design/match', {
            method: 'POST',
            body: lightweight,
          })
        : {};
      const draft = draftFromDesign(frame, getDesignContracts(), choices);
      suppressDirtyRef.current = true;
      insertDesignDraft(store.getState(), draft);
      suppressDirtyRef.current = false;

      const nextNames = buildNodeNames(frame);
      const initialMeta: WorkspaceMeta = {
        nodeNames: nextNames,
        analysis: null,
        frame: lightweight,
        requirementsById: {},
      };
      setMeta(initialMeta);

      const created = await requestJson<ServerPageResponse>('/pages', {
        method: 'POST',
        body: { schema: store.getState().schema, designMeta: initialMeta },
      });
      setCurrentSlug(created.slug);
      setDirty(false);
      syncUrlSlug(created.slug);
      void refreshPageList();

      const draftGaps = Object.values(draft.nodes).filter((n) => n.type === 'DesignGap');
      setPreviewRefUrl(frame.previewUrl);
      const target = draftGaps[0]?.id ?? draft.nodes[draft.rootId]!.childrenIds[0]!;
      store.getState().selectNode(target);
      setImportOpen(false);
      setTab('agents');
      setNotice(`已导入「${created.title}」。`);
      if (autoAnalyze) {
        await runAgent1Analysis(lightweight, nextNames, created.slug);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function getRequirement(id: string, fallback = '') {
    return meta.requirementsById[id] ?? fallback;
  }

  function setRequirement(id: string, value: string) {
    setMeta((prev) => ({
      ...prev,
      requirementsById: { ...prev.requirementsById, [id]: value },
    }));
    setDirty(true);
  }

  function updateRecognizedComponent(
    canvasNodeId: string,
    patch: Partial<RecognizedComponent>,
  ) {
    setMeta((prev) => {
      if (!prev.analysis) return prev;
      return {
        ...prev,
        analysis: {
          ...prev.analysis,
          components: prev.analysis.components.map((c) =>
            c.canvasNodeId === canvasNodeId ? { ...c, ...patch } : c,
          ),
        },
      };
    });
    setDirty(true);
  }

  function toggleModificationEnabled(canvasNodeId: string, modId: string) {
    setMeta((prev) => {
      const cur = prev.disabledModIds?.[canvasNodeId] ?? [];
      const next = cur.includes(modId) ? cur.filter((x) => x !== modId) : [...cur, modId];
      return {
        ...prev,
        disabledModIds: { ...(prev.disabledModIds ?? {}), [canvasNodeId]: next },
      };
    });
    setDirty(true);
  }

  const workPlan = useMemo(() => {
    if (!meta.analysis) return null;
    const filteredAnalysis: DesignAnalysis = {
      ...meta.analysis,
      components: meta.analysis.components.map((c) => {
        const disabled = meta.disabledModIds?.[c.canvasNodeId] ?? [];
        const customReq = meta.requirementsById[c.canvasNodeId];
        return {
          ...c,
          ...(customReq ? { interaction: customReq } : {}),
          modifications: (c.modifications ?? []).filter((m) => !disabled.includes(m.id)),
        };
      }),
    };
    return buildDevWorkPlanFromAnalysis(filteredAnalysis, currentSlug ?? undefined);
  }, [meta.analysis, meta.disabledModIds, meta.requirementsById, currentSlug]);

  async function handleRunAgent2Coding(comp: RecognizedComponent, template?: string) {
    if (generatingKey) return;
    const reqText = getRequirement(comp.canvasNodeId, comp.interaction);
    const disabledMods = meta.disabledModIds?.[comp.canvasNodeId] ?? [];
    const payload = buildTaskForRecognized(comp, meta.frame, reqText, disabledMods);
    const compKey = payload.componentName || sanitizeComponentKey(comp.componentName);
    setGeneratingKey(comp.canvasNodeId);
    setNotice(
      payload.action === 'modify_existing'
        ? `正在增量改造 ${payload.baseMaterialType} → ${compKey}…`
        : `正在生成 ${compKey}…`,
    );
    try {
      const raw = await requestJson('/design/generate', {
        method: 'POST',
        body: { task: payload, key: compKey, template },
      });
      const result = codingGenerationResultSchema.parse(raw);
      setCodingResults((prev) => ({ ...prev, [comp.canvasNodeId]: result }));
      setNotice(`已生成 ${result.key} (v${result.contract.version})。`);
    } catch (err) {
      setNotice('生成失败：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setGeneratingKey(null);
    }
  }

  async function handleBatchRunWorkPlan(template?: string) {
    if (!workPlan || batchGenerating || generatingKey) return;
    const tasks = workPlan.devTasks;
    if (!tasks.length) return;
    setBatchGenerating(true);
    let okCount = 0;
    try {
      for (const item of tasks) {
        const firstNodeId = item.targetCanvasNodeIds[0];
        const comp = firstNodeId ? compByCanvasId.get(firstNodeId) : undefined;
        if (!comp) continue;
        await handleRunAgent2Coding(comp, template);
        okCount++;
      }
      setNotice(`工作单批量派发完成（${okCount}/${tasks.length}）。`);
    } finally {
      setBatchGenerating(false);
    }
  }

  async function handlePublishComponentToLibrary(comp: RecognizedComponent, keyName: string) {
    if (publishingKey) return;
    setPublishingKey(comp.canvasNodeId);
    setNotice(`正在发布 ${keyName}…`);
    try {
      const res = await requestJson<{
        type: string;
        publishedPath: string;
        editDiffRatio: number;
      }>('/design/publish', {
        method: 'POST',
        body: { key: keyName },
      });
      setNotice(`已发布 ${res.type}。`);
    } catch (err) {
      setNotice('发布失败：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setPublishingKey(null);
    }
  }

  async function handleUpgradeComponent(
    comp: RecognizedComponent,
    contract: DesignContract,
    isDraft = false,
  ) {
    const key = comp.reusableGroup || comp.componentName;
    const members = comp.reusableGroup ? (groupMembers.get(key) ?? [comp]) : [comp];
    const targets = members
      .filter((m) => store.getState().schema.nodes[m.canvasNodeId])
      .map((m) => ({
        canvasNodeId: m.canvasNodeId,
        task: buildTaskForRecognized(m, meta.frame, getRequirement(m.canvasNodeId, m.interaction)),
      }));
    const count = replaceNodesWithContract(store.getState(), targets, contract, isDraft);
    if (count > 0) {
      if (currentSlug) {
        try {
          await persistCurrentDraft({ schema: store.getState().schema });
        } catch {
          // Allow retry save manually
        }
      }
      setNotice(isDraft ? `已挂载 ${contract.key}。` : `已换成 ${contract.key}。`);
    }
  }

  const renderImportControls = () => (
    <>
      <div className="design-row-actions">
        <label className="design-file design-btn-primary">
          选择 JSON
          <input
            type="file"
            accept=".json"
            disabled={busy}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (file)
                void importFrame(async () => readExport(JSON.parse(await file.text()), file.name));
            }}
          />
        </label>
        <button disabled={busy} onClick={() => void importFrame(async () => readExport(sample))}>
          使用示例
        </button>
      </div>

      <label htmlFor="frame-url">Figma 链接</label>
      <input
        id="frame-url"
        value={link}
        onChange={(e) => setLink(e.target.value)}
        placeholder="https://www.figma.com/design/…"
      />
      <label className="design-check">
        <input
          type="checkbox"
          checked={autoAnalyze}
          onChange={(e) => setAutoAnalyze(e.target.checked)}
        />
        导入后识别组件
      </label>
      <label className="design-check">
        <input
          type="checkbox"
          checked={useModelMatch}
          onChange={(e) => setUseModelMatch(e.target.checked)}
        />
        匹配已有组件
      </label>
      <button
        className="design-btn-full"
        style={{ marginTop: 8 }}
        disabled={busy || !link.trim()}
        onClick={() =>
          void importFrame(async () =>
            designFrameSchema.parse(
              await requestJson('/design/figma', { method: 'POST', body: { url: link } }),
            ),
          )
        }
      >
        {busy ? '导入中…' : '从链接导入'}
      </button>
    </>
  );

  const selectedGroupKey = selectedComp
    ? selectedComp.reusableGroup || selectedComp.componentName
    : '';
  const selectedGroupMembers = selectedComp ? (groupMembers.get(selectedGroupKey) ?? [selectedComp]) : [];
  const selectedPublished = selectedComp ? publishedForComp.get(selectedComp.canvasNodeId) : undefined;
  const selectedDraft = selectedComp ? draftForComp.get(selectedComp.canvasNodeId) : undefined;
  const selectedDraftPath = selectedDraft
    ? getDevDraftFilePath(selectedDraft.key) ??
      `packages/ui-materials/src/design/drafts/${selectedDraft.key}.tsx`
    : undefined;
  const selectedNodeIsDev = Boolean(node?.type.startsWith('design.') && node.type.endsWith('@dev'));
  const selectedNodeIsPublished = Boolean(
    node?.type.startsWith('design.') && !node.type.endsWith('@dev'),
  );
  const selectedCodingResult = selectedComp ? codingResults[selectedComp.canvasNodeId] : undefined;

  return (
    <main className="design-workspace">
      <header className="design-topbar">
        <div className="design-topbar-left">
          <button
            className="design-page-switcher"
            onClick={() => {
              void refreshPageList();
              setPagesModalOpen(true);
            }}
          >
            <span className="design-topbar-title">
              {currentSlug ? pageTitle : '选择页面'}
            </span>
            <span style={{ opacity: 0.75, fontSize: 11 }}>
              ({pages.length}) ▾
            </span>
          </button>
        </div>

        <div className="design-mode-tabs" role="tablist" aria-label="视图">
          <button
            role="tab"
            aria-selected={tab === 'agents'}
            className={`design-mode-tab${tab === 'agents' ? ' is-active' : ''}`}
            onClick={() => setTab('agents')}
          >
            画布
          </button>
          <button
            role="tab"
            aria-selected={tab === 'verify'}
            className={`design-mode-tab${tab === 'verify' ? ' is-active' : ''}`}
            disabled={!hasPage}
            onClick={() => setTab('verify')}
          >
            预览
          </button>
          <button
            role="tab"
            aria-selected={tab === 'evals'}
            className={`design-mode-tab${tab === 'evals' ? ' is-active' : ''}`}
            onClick={() => setTab('evals')}
          >
            评测
          </button>
        </div>

        <div className="design-topbar-right">
          {hasPage && tab !== 'evals' && (
            <>
              {workPlan && (
                <button
                  className="design-btn-agent"
                  onClick={() => setWorkPlanOpen(true)}
                >
                  工作单 ({workPlan.devTasks.length})
                </button>
              )}
              <button
                disabled={saving || (!dirty && Boolean(currentSlug))}
                onClick={() =>
                  void persistCurrentDraft()
                    .then(() => setNotice('已保存'))
                    .catch((e) =>
                      setNotice('保存失败：' + (e instanceof Error ? e.message : String(e))),
                    )
                }
              >
                {saving ? '保存中…' : dirty ? '保存*' : '已保存'}
              </button>
              <button className="design-import-trigger" onClick={() => setImportOpen(true)}>
                导入
              </button>
            </>
          )}
          <button disabled={!undoCount} onClick={() => store.getState().undo()}>
            撤销
          </button>
          <button disabled={!redoCount} onClick={() => store.getState().redo()}>
            重做
          </button>
        </div>
      </header>

      {tab === 'evals' ? (
        <DesignEvalDashboard apiBase={api} />
      ) : !hasPage ? (
        <section className="design-empty-wrap">
          <div className="design-empty-card">
            <h1>导入设计稿</h1>
            {renderImportControls()}
            {!loadingPages && pages.length > 0 && (
              <>
                <hr className="design-divider" />
                <label>已保存（{pages.length}）</label>
                <div className="design-page-list">
                  {pages.map((p) => (
                    <button
                      key={p.id}
                      className="design-page-item"
                      onClick={() => void openServerPage(p.slug)}
                    >
                      <div>
                        <div className="design-comp-title">{p.title}</div>
                        <div className="design-comp-code">
                          {p.componentCount} 个组件
                        </div>
                      </div>
                      <span className="design-badge is-static">打开</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </section>
      ) : tab === 'verify' ? (
        <div className="design-columns is-verify">
          <section className="design-stage">
            <div className="design-stagebar">
              <span>预览</span>
              <button onClick={() => setTab('agents')}>返回</button>
            </div>
            <div className="design-paper">
              {previewSandboxOrigin ? (
                <PreviewSandboxFrame
                  sandboxOrigin={previewSandboxOrigin}
                  pageSchema={schema as unknown as WirePageData}
                  mode="live"
                  selectedNodeId={selectedId}
                  remoteMaterials={remoteMaterials}
                  onSelectNode={(id) => id && select(id, { raw: true })}
                  onMaterialLoadError={(type, msg) =>
                    setNotice(`预览沙箱加载远程组件 ${type} 失败：${msg}`)
                  }
                />
              ) : (
                <PageRenderer
                  key={`verify-stage-r${draftRevision}-rm${remoteTick}`}
                  schema={schema}
                  mode="live"
                  selectedNodeId={null}
                  onSelectNode={(id) => select(id, { raw: true })}
                />
              )}
            </div>
          </section>

          <aside>
            <div className="design-panel-head">
              <h2>属性</h2>
            </div>
            {meta.analysis && (
              <div className="design-comp-list" style={{ marginBottom: 12 }}>
                {meta.analysis.components.map((comp) => {
                  const n = schema.nodes[comp.canvasNodeId];
                  const isActive = selectedId === comp.canvasNodeId;
                  return (
                    <button
                      key={comp.canvasNodeId}
                      className={`design-comp-card${isActive ? ' is-active' : ''}`}
                      onClick={() => select(comp.canvasNodeId, { raw: true })}
                    >
                      <div className="design-comp-head">
                        <span className="design-comp-title">{comp.title}</span>
                        <span className="design-comp-code">{n?.type ?? comp.componentName}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
            <hr className="design-divider" />
            {node ? (
              <SchemaFormInspector
                node={node}
                optionsByProvider={{}}
                onUpdateProps={(partial) => store.getState().updateNodeProps(node.id, partial)}
              />
            ) : (
              <p className="design-panel-sub">点选一个组件。</p>
            )}
          </aside>
        </div>
      ) : (
        <div className="design-columns">
          <aside>
            <div className="design-panel-head">
              <h2>组件</h2>
              <button
                className="design-btn-ghost"
                disabled={busy || analyzing || !meta.frame}
                onClick={() => {
                  if (meta.frame) void runAgent1Analysis(meta.frame, meta.nodeNames);
                }}
              >
                {analyzing ? '识别中…' : '重新识别'}
              </button>
            </div>

            {draftErrors.length > 0 && (
              <div className="design-draft-error">
                {draftErrors.map((e) => (
                  <div key={e.file}>{e.message}</div>
                ))}
              </div>
            )}

            {meta.analysis ? (
              <div className="design-comp-list">
                {meta.analysis.components.map((comp) => {
                  const isActive =
                    selectedId === comp.canvasNodeId || enclosingComp?.id === comp.id;
                  const groupKey = comp.reusableGroup || comp.componentName;
                  const groupCount = groupMembers.get(groupKey)?.length ?? 1;
                  const published = publishedForComp.get(comp.canvasNodeId);
                  const draft = draftForComp.get(comp.canvasNodeId);
                  const nodeType = schema.nodes[comp.canvasNodeId]?.type ?? '';
                  const isDevMounted =
                    nodeType.startsWith('design.') && nodeType.endsWith('@dev');
                  const isPubMounted =
                    nodeType.startsWith('design.') && !nodeType.endsWith('@dev');
                  const badge = isDevMounted
                    ? { text: '草稿', tone: 'is-dev' }
                    : isPubMounted
                      ? { text: '已发布', tone: 'is-published' }
                      : draft
                        ? { text: '待挂载', tone: 'is-dev' }
                        : published
                          ? { text: '可复用', tone: 'is-published' }
                          : comp.status === 'reuse_direct'
                            ? { text: '直接复用', tone: 'is-matched' }
                            : comp.status === 'modify_existing'
                              ? { text: '需改造', tone: 'is-dev' }
                              : comp.status === 'static_layout'
                                ? { text: '静态', tone: 'is-static' }
                                : { text: '新组件', tone: 'is-new' };
                  return (
                    <button
                      key={comp.canvasNodeId}
                      className={`design-comp-card${isActive ? ' is-active' : ''}`}
                      onClick={() => select(comp.canvasNodeId, { scroll: true })}
                    >
                      <div className="design-comp-head">
                        <span className="design-comp-title">{comp.title}</span>
                        <span className={`design-badge ${badge.tone}`}>{badge.text}</span>
                      </div>
                      <div className="design-comp-code">
                        {comp.componentName}
                        {groupCount > 1 ? ` · ×${groupCount}` : ''}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <button
                className="design-btn-agent design-btn-full"
                disabled={busy || analyzing || !meta.frame}
                onClick={() => {
                  if (meta.frame) void runAgent1Analysis(meta.frame, meta.nodeNames);
                }}
              >
                {analyzing ? '识别中…' : '识别组件'}
              </button>
            )}

            {gaps.length > 0 && (
              <details className="design-details" open>
                <summary>未实现（{gaps.length}）</summary>
                <div className="design-comp-list" style={{ marginTop: 8 }}>
                  {gaps.map((g) => (
                    <button
                      className={`design-comp-card${selectedId === g.id ? ' is-active' : ''}`}
                      key={g.id}
                      onClick={() => select(g.id, { scroll: true, raw: true })}
                    >
                      <span className="design-comp-title">
                        {g.type === 'DesignGap' && (g.props.task as ComponentTask).name}
                      </span>
                    </button>
                  ))}
                </div>
              </details>
            )}

            <details className="design-details">
              <summary>
                组件库（{builtinCatalog.length + publishedCatalog.length + drafts.length}）
              </summary>
              <div style={{ marginTop: 8 }}>
                {builtinCatalog.map((c) => (
                  <div key={c.type} style={{ fontSize: 12, marginBottom: 4 }}>
                    <strong>{c.title}</strong>{' '}
                    <span className="design-badge is-matched">{c.type}</span>
                  </div>
                ))}
                {publishedCatalog.map((c) => (
                  <div key={c.key + c.version} style={{ fontSize: 12, marginBottom: 4 }}>
                    <strong>{c.title}</strong>{' '}
                    <span className="design-badge is-published">
                      design.{c.key}@{c.version}
                    </span>
                  </div>
                ))}
                {drafts.map((d) => (
                  <div key={d.key + '@dev'} style={{ fontSize: 12, marginBottom: 4 }}>
                    <strong>{d.title}</strong>{' '}
                    <span className="design-badge is-dev">{d.key}@dev</span>
                  </div>
                ))}
              </div>
            </details>
          </aside>

          {/* Center Stage: Figma Reproduction Canvas */}
          <section className="design-stage">
            <div className="design-stagebar">
              <span>{canvasLiveMode ? '预览' : '画布'}</span>
              <div className="design-row-actions">
                {previewRefUrl && (
                  <a href={previewRefUrl} target="_blank" rel="noreferrer">
                    原稿
                  </a>
                )}
                <button
                  style={{ fontSize: 11, padding: '3px 8px' }}
                  onClick={() => setCanvasLiveMode((v) => !v)}
                >
                  {canvasLiveMode ? '看边界' : '预览'}
                </button>
              </div>
            </div>
            <div className={`design-paper${canvasLiveMode ? '' : ' is-architect'}`}>
              <PageRenderer
                key={`design-stage-r${draftRevision}`}
                schema={schema}
                mode={canvasLiveMode ? 'live' : 'canvas'}
                selectedNodeId={canvasLiveMode ? null : selectedId}
                nodeLabels={nodeLabels}
                componentHighlights={componentHighlights}
                onSelectNode={(id) => select(id)}
              />
            </div>
          </section>

          <aside>
            <div className="design-panel-head">
              <h2>属性</h2>
            </div>

            {selectedComp ? (
              <>
                <div className="design-spec-card">
                  <div className="design-spec-title">{selectedComp.title}</div>
                  <div className="design-spec-meta">
                    <code>{selectedComp.componentName}</code>
                    {' · '}
                    {componentKind(selectedComp)}
                    {selectedGroupMembers.length > 1
                      ? ` · ${selectedGroupMembers.length} 处`
                      : ''}
                  </div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                    <select
                      aria-label="组件处理策略"
                      value={selectedComp.status}
                      onChange={(e) => {
                        const nextStatus = e.target.value as RecognizedComponentStatus;
                        const fallbackBase =
                          selectedComp.matchedMaterialType ||
                          builtinCatalog[0]?.type ||
                          (publishedCatalog[0]
                            ? `design.${publishedCatalog[0].key}@${publishedCatalog[0].version}`
                            : undefined);
                        updateRecognizedComponent(selectedComp.canvasNodeId, {
                          status: nextStatus,
                          matchedMaterialType:
                            nextStatus === 'reuse_direct' || nextStatus === 'modify_existing'
                              ? fallbackBase
                              : undefined,
                        });
                      }}
                      style={{ fontSize: 12, padding: '4px 6px', borderRadius: 6 }}
                    >
                      <option value="reuse_direct">直接复用 (0开发)</option>
                      <option value="modify_existing">增量改造老组件</option>
                      <option value="new_component">全新开发</option>
                      <option value="static_layout">静态布局</option>
                    </select>
                    {(selectedComp.status === 'reuse_direct' ||
                      selectedComp.status === 'modify_existing') && (
                      <select
                        aria-label="基准老组件"
                        value={selectedComp.matchedMaterialType ?? ''}
                        onChange={(e) =>
                          updateRecognizedComponent(selectedComp.canvasNodeId, {
                            matchedMaterialType: e.target.value || undefined,
                          })
                        }
                        style={{ fontSize: 12, padding: '4px 6px', borderRadius: 6, flex: 1 }}
                      >
                        {builtinCatalog.map((c) => (
                          <option key={c.type} value={c.type}>
                            内置: {c.title} ({c.type})
                          </option>
                        ))}
                        {publishedCatalog.map((c) => {
                          const t = `design.${c.key}@${c.version}`;
                          return (
                            <option key={t} value={t}>
                              已发布: {c.title} ({t})
                            </option>
                          );
                        })}
                      </select>
                    )}
                  </div>
                </div>

                {selectedComp.status === 'modify_existing' &&
                  selectedComp.modifications &&
                  selectedComp.modifications.length > 0 && (
                    <div className="design-spec-card">
                      <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                        修改清单（勾选生效）
                      </div>
                      {selectedComp.modifications.map((m) => {
                        const disabled = (
                          meta.disabledModIds?.[selectedComp.canvasNodeId] ?? []
                        ).includes(m.id);
                        return (
                          <label
                            key={m.id}
                            style={{
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: 6,
                              fontSize: 12,
                              marginBottom: 6,
                              opacity: disabled ? 0.5 : 1,
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={!disabled}
                              onChange={() =>
                                toggleModificationEnabled(selectedComp.canvasNodeId, m.id)
                              }
                            />
                            <span>
                              <span className="design-badge is-dev" style={{ marginRight: 4 }}>
                                {MOD_KIND_LABEL[m.kind] ?? m.kind}
                              </span>
                              {m.targetProp ? <code>{m.targetProp}</code> : null}{' '}
                              {m.description}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}

                <div style={{ marginBottom: 10 }}>
                  <label
                    htmlFor="dev-requirement-input"
                    style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 4 }}
                  >
                    研发交互 / 改造约束（交给 Agent 2）
                  </label>
                  <textarea
                    id="dev-requirement-input"
                    rows={2}
                    value={getRequirement(selectedComp.canvasNodeId, selectedComp.interaction)}
                    onChange={(e) => setRequirement(selectedComp.canvasNodeId, e.target.value)}
                    placeholder="补充点击交互、状态切换或改造要求…"
                    style={{ width: '100%', fontSize: 12, padding: 6, borderRadius: 6 }}
                  />
                </div>

                {selectedComp.props.length > 0 ? (
                  <table className="design-props-table">
                    <thead>
                      <tr>
                        <th>字段</th>
                        <th>类型</th>
                        <th>示例</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedComp.props.map((p) => (
                        <tr key={p.key}>
                          <td>
                            {p.label}
                            <div className="design-comp-code">{p.key}</div>
                            {p.helpText && (
                              <div style={{ fontSize: 10, color: '#64748b', marginTop: 2 }}>
                                {p.helpText}
                              </div>
                            )}
                          </td>
                          <td>{PROP_TYPE_LABEL[p.type] ?? p.type}</td>
                          <td>{p.sample || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p className="design-panel-sub">没有可配置字段。</p>
                )}

                <div className="design-row-actions">
                  <button
                    className="design-btn-agent"
                    disabled={Boolean(generatingKey)}
                    onClick={() => void handleRunAgent2Coding(selectedComp)}
                  >
                    {generatingKey === selectedComp.canvasNodeId
                      ? '生成中…'
                      : selectedComp.status === 'modify_existing'
                        ? '增量改造代码'
                        : selectedDraft
                          ? '重新生成'
                          : '生成代码'}
                  </button>
                  <button
                    disabled={Boolean(generatingKey)}
                    onClick={() => void handleRunAgent2Coding(selectedComp, 'details')}
                  >
                    离线生成
                  </button>
                  <button
                    onClick={() => {
                      const reqText = getRequirement(
                        selectedComp.canvasNodeId,
                        selectedComp.interaction,
                      );
                      const disabledMods = meta.disabledModIds?.[selectedComp.canvasNodeId] ?? [];
                      const payload = buildTaskForRecognized(
                        selectedComp,
                        meta.frame,
                        reqText,
                        disabledMods,
                      );
                      downloadJson(`${payload.componentName || 'Component'}.task.json`, payload);
                    }}
                  >
                    导出
                  </button>
                </div>

                {(selectedDraft || selectedPublished) && (
                  <div className="design-row-actions" style={{ marginTop: 8 }}>
                    {selectedDraft && !selectedNodeIsDev && (
                      <button
                        className="design-btn-primary"
                        onClick={() =>
                          void handleUpgradeComponent(selectedComp, selectedDraft, true)
                        }
                      >
                        {selectedGroupMembers.length > 1
                          ? `挂载 ×${selectedGroupMembers.length}`
                          : '挂载到画布'}
                      </button>
                    )}
                    {selectedDraft && (
                      <button
                        disabled={Boolean(publishingKey)}
                        onClick={() =>
                          void handlePublishComponentToLibrary(selectedComp, selectedDraft.key)
                        }
                      >
                        {publishingKey === selectedComp.canvasNodeId ? '发布中…' : '发布'}
                      </button>
                    )}
                    {selectedPublished && !selectedNodeIsPublished && (
                      <button
                        className="design-btn-primary"
                        onClick={() =>
                          void handleUpgradeComponent(selectedComp, selectedPublished, false)
                        }
                      >
                        用正式版
                      </button>
                    )}
                  </div>
                )}

                {(selectedCodingResult || selectedDraftPath) && (
                  <details className="design-details">
                    <summary>生成结果</summary>
                    {selectedCodingResult && (
                      <div className="design-badges" style={{ marginTop: 8 }}>
                        <span
                          className={`design-badge ${
                            selectedCodingResult.verification.astCheckPassed &&
                            selectedCodingResult.verification.typecheckPassed &&
                            selectedCodingResult.verification.ssrDualModePassed
                              ? 'is-matched'
                              : 'is-new'
                          }`}
                        >
                          {selectedCodingResult.verification.astCheckPassed &&
                          selectedCodingResult.verification.typecheckPassed &&
                          selectedCodingResult.verification.ssrDualModePassed
                            ? '通过'
                            : '未通过'}
                        </span>
                        <span className="design-badge is-static">
                          字段绑定 {selectedCodingResult.verification.propSensitivity.rate}%
                        </span>
                      </div>
                    )}
                    {selectedCodingResult?.verification.propSensitivity.unbound.length ? (
                      <p className="design-panel-sub" style={{ marginTop: 8 }}>
                        未绑定：
                        {selectedCodingResult.verification.propSensitivity.unbound.join('、')}
                      </p>
                    ) : null}
                    {selectedDraftPath && (
                      <div className="design-spec-meta" style={{ marginTop: 8 }}>
                        <code>{selectedDraftPath}</code>
                      </div>
                    )}
                    {selectedCodingResult && (
                      <pre className="design-cli-box" style={{ maxHeight: 220, whiteSpace: 'pre' }}>
                        {selectedCodingResult.sourceCode}
                      </pre>
                    )}
                  </details>
                )}
              </>
            ) : task && node ? (
              <>
                <div className="design-spec-card">
                  <div className="design-spec-title">{task.name}</div>
                  {task.componentName && (
                    <div className="design-spec-meta">
                      <code>{task.componentName}</code>
                    </div>
                  )}
                </div>
                {task.suggestedProps && task.suggestedProps.length > 0 && (
                  <table className="design-props-table">
                    <thead>
                      <tr>
                        <th>字段</th>
                        <th>类型</th>
                        <th>示例</th>
                      </tr>
                    </thead>
                    <tbody>
                      {task.suggestedProps.map((p) => (
                        <tr key={p.key}>
                          <td>
                            {p.label}
                            <div className="design-comp-code">{p.key}</div>
                          </td>
                          <td>{PROP_TYPE_LABEL[p.type] ?? p.type}</td>
                          <td>{p.sample || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {matchPublished(task, publishedCatalog) && (
                  <button
                    className="design-btn-primary design-btn-full"
                    onClick={() => {
                      if (fillDesignGap(store.getState(), node.id, getDesignContracts())) {
                        setNotice('已用组件库补全。');
                      }
                    }}
                  >
                    用组件库补全
                  </button>
                )}
              </>
            ) : (
              <p className="design-panel-sub">点选一个组件。</p>
            )}
          </aside>
        </div>
      )}

      {pagesModalOpen && (
        <div
          className="design-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPagesModalOpen(false);
          }}
        >
          <div className="design-modal" role="dialog" aria-label="切换页面">
            <div className="design-modal-head">
              <h2>已保存（{pages.length}）</h2>
              <button onClick={() => setPagesModalOpen(false)}>关闭</button>
            </div>
            <div className="design-page-list">
              {pages.length === 0 ? (
                <p className="design-panel-sub">还没有页面。</p>
              ) : (
                pages.map((p) => (
                  <button
                    key={p.id}
                    className={`design-page-item${p.slug === currentSlug ? ' is-active' : ''}`}
                    onClick={() => void openServerPage(p.slug)}
                  >
                    <div>
                      <div className="design-comp-title">{p.title}</div>
                      <div className="design-comp-code">{p.componentCount} 个组件</div>
                    </div>
                    <span className="design-badge is-static">打开</span>
                  </button>
                ))
              )}
            </div>
            <div style={{ marginTop: 12 }}>
              <button
                className="design-btn-primary design-btn-full"
                onClick={() => {
                  setPagesModalOpen(false);
                  setImportOpen(true);
                }}
              >
                导入
              </button>
            </div>
          </div>
        </div>
      )}

      {workPlanOpen && workPlan && (
        <div
          className="design-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setWorkPlanOpen(false);
          }}
        >
          <div
            className="design-modal"
            role="dialog"
            aria-label="开发确认工作单"
            style={{ maxWidth: 640, width: '92vw' }}
          >
            <div className="design-modal-head">
              <h2>开发确认工作单（DevWorkPlan）</h2>
              <button onClick={() => setWorkPlanOpen(false)}>关闭</button>
            </div>
            <div className="design-spec-meta" style={{ marginBottom: 12 }}>
              直接复用 {workPlan.directReuseItems.length} 处（0 开发） · 需改造/新开发去重任务{' '}
              {workPlan.devTasks.length} 项
            </div>

            {workPlan.directReuseItems.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                  直接复用（运营可直配）
                </div>
                {workPlan.directReuseItems.map((item) => (
                  <div
                    key={item.canvasNodeId}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 12,
                      padding: '6px 8px',
                      borderRadius: 6,
                      background: '#f8fafc',
                      marginBottom: 4,
                    }}
                  >
                    <span>{item.title}</span>
                    <span className="design-badge is-matched">{item.materialType}</span>
                  </div>
                ))}
              </div>
            )}

            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
              研发任务清单（同构组件已自动合并）
            </div>
            {workPlan.devTasks.length === 0 ? (
              <p className="design-panel-sub">本页暂无需要开发或改造的组件。</p>
            ) : (
              <div style={{ maxHeight: 300, overflowY: 'auto', marginBottom: 12 }}>
                {workPlan.devTasks.map((t) => {
                  const firstNodeId = t.targetCanvasNodeIds[0]!;
                  const comp = compByCanvasId.get(firstNodeId);
                  return (
                    <div key={t.taskId} className="design-spec-card" style={{ marginBottom: 8 }}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                        }}
                      >
                        <div>
                          <strong>{t.title}</strong> <code>{t.componentName}</code>
                          {t.targetCanvasNodeIds.length > 1 && (
                            <span className="design-comp-code">
                              {' '}
                              · 回填 ×{t.targetCanvasNodeIds.length}
                            </span>
                          )}
                        </div>
                        <span
                          className={`design-badge ${t.action === 'modify_existing' ? 'is-dev' : 'is-new'}`}
                        >
                          {t.action === 'modify_existing'
                            ? `改造 ${t.baseMaterialType}`
                            : '新开发'}
                        </span>
                      </div>
                      {t.approvedModifications.length > 0 && (
                        <div className="design-comp-code" style={{ marginTop: 4 }}>
                          修改项：{t.approvedModifications.map((m) => m.description).join('；')}
                        </div>
                      )}
                      {comp && (
                        <div className="design-row-actions" style={{ marginTop: 6 }}>
                          <button
                            className="design-btn-agent"
                            disabled={Boolean(generatingKey) || batchGenerating}
                            onClick={() => void handleRunAgent2Coding(comp)}
                          >
                            {generatingKey === comp.canvasNodeId ? '生成中…' : '派发 Agent 2'}
                          </button>
                          <button
                            disabled={Boolean(generatingKey) || batchGenerating}
                            onClick={() => void handleRunAgent2Coding(comp, 'details')}
                          >
                            离线演练
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="design-row-actions">
              <button
                className="design-btn-agent"
                disabled={!workPlan.devTasks.length || batchGenerating || Boolean(generatingKey)}
                onClick={() => void handleBatchRunWorkPlan()}
              >
                {batchGenerating ? '批量生成中…' : '一键派发全部待开发任务'}
              </button>
              <button
                onClick={() =>
                  downloadJson(`${currentSlug || 'page'}.work-plan.json`, workPlan)
                }
              >
                导出工作单 JSON
              </button>
            </div>
          </div>
        </div>
      )}

      {importOpen && (
        <div
          className="design-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setImportOpen(false);
          }}
        >
          <div className="design-modal" role="dialog" aria-label="导入">
            <div className="design-modal-head">
              <h2>导入</h2>
              <button onClick={() => setImportOpen(false)}>关闭</button>
            </div>
            {renderImportControls()}
          </div>
        </div>
      )}

      {notice && <footer role="status">{notice}</footer>}
    </main>
  );
}
