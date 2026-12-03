import {
  type BoundingRectPayload,
  type ComponentNode,
  type ComponentType,
  type NodeId,
  type PageData,
  centsToYuan,
  yuanToCents,
} from '@flash/schema-protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { streamAiCampaignIntoStore } from '../ai/stream-parser.js';
import { CanvasRpcBridge } from '../rpc/canvas-rpc.js';
import { editorStore, useEditorStore } from '../store/editor-store.js';

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE ??
  'http://localhost:4000/api';
const RENDER_ENGINE_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_RENDER_BASE ??
  'http://localhost:3000';
const DEFAULT_SLUG = 'ny-2026';

interface ReleaseItem {
  id: string;
  versionNum: number;
  staticHtmlPath: string | null;
  createdAt: string;
}

interface CouponItem {
  id: string;
  title: string;
  discountCents: number;
  thresholdCents: number;
  totalStock: number;
  remainingStock: number;
}

interface PageMeta {
  id: string;
  slug: string;
  title: string;
  activeReleaseId: string | null;
  grayReleaseId: string | null;
  grayRatio: number;
  releases: ReleaseItem[];
  coupons: CouponItem[];
}

interface FunnelBucket {
  releaseId: string;
  label: string;
  pv: number;
  expose: number;
  click: number;
  claim: number;
  avgTtfb: number | null;
  avgFcp: number | null;
  avgLcp: number | null;
  avgCls: number | null;
}

function createMaterialPreset(type: Exclude<ComponentType, 'PageRoot'>, couponId?: string): ComponentNode {
  const id = `${type.toLowerCase()}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;

  switch (type) {
    case 'Banner':
      return {
        id,
        type: 'Banner',
        parentId: 'root',
        childrenIds: [],
        props: {
          imageUrl: 'https://images.unsplash.com/photo-1607082348824-0a96f2a4b9da?auto=format&fit=crop&w=900&q=80',
          aspectRatio: 2.1,
        },
      };
    case 'Countdown':
      return {
        id,
        type: 'Countdown',
        parentId: 'root',
        childrenIds: [],
        props: {
          targetTime: Date.now() + 1000 * 60 * 60 * 6,
          prefixText: '距大促巅峰结束仅剩',
          themeColor: '#e02e24',
        },
      };
    case 'CouponCard':
      return {
        id,
        type: 'CouponCard',
        parentId: 'root',
        childrenIds: [],
        props: {
          couponId: couponId || 'coupon_ny_50',
          title: '全场数码满199减50神券',
          discountCents: 5000,
          thresholdCents: 19900,
          buttonText: '立即疯抢',
        },
      };
    case 'ProductGrid':
      return {
        id,
        type: 'ProductGrid',
        parentId: 'root',
        childrenIds: [],
        props: {
          columns: 2,
          items: [
            {
              id: `sku_${Date.now()}_1`,
              name: '旗舰无线主动降噪耳机 Pro',
              imageUrl:
                'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=500&q=80',
              priceCents: 29900,
              originalPriceCents: 59900,
            },
            {
              id: `sku_${Date.now()}_2`,
              name: '超薄磁吸快充移动电源 10000mAh',
              imageUrl:
                'https://images.unsplash.com/photo-1609091839311-d5365f9ff1c5?auto=format&fit=crop&w=500&q=80',
              priceCents: 9900,
              originalPriceCents: 16900,
            },
          ],
        },
      };
  }
}

export function StudioWorkbench() {
  const schema = useEditorStore((s) => s.schema);
  const selectedNodeId = useEditorStore((s) => s.selectedNodeId);
  const undoCount = useEditorStore((s) => s.undoStack.length);
  const redoCount = useEditorStore((s) => s.redoStack.length);

  const [activeTab, setActiveTab] = useState<'builder' | 'release' | 'telemetry'>('builder');
  const [pageMeta, setPageMeta] = useState<PageMeta | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>('正在连接后端控制面...');
  const [boundingRect, setBoundingRect] = useState<BoundingRectPayload | null>(null);
  const [aiPrompt, setAiPrompt] = useState<string>(
    '帮我生成一个2026数码年货节主会场，包含头图、6小时倒计时、满199减50和无门槛20元两档神券、以及2列爆款数码商品宫格',
  );
  const [aiGenerating, setAiGenerating] = useState(false);
  const [grayRatioInput, setGrayRatioInput] = useState<number>(0);
  const [selectedGrayReleaseId, setSelectedGrayReleaseId] = useState<string>('');
  const [funnelBuckets, setFunnelBuckets] = useState<FunnelBucket[]>([]);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const bridgeRef = useRef<CanvasRpcBridge | null>(null);
  const canvasReadyRef = useRef(false);

  const syncFullSchemaToIframe = useCallback(async (targetSchema: PageData, selId: NodeId | null) => {
    if (!bridgeRef.current || !canvasReadyRef.current) return;
    try {
      await bridgeRef.current.request('INIT_SCHEMA', {
        schema: targetSchema,
        selectedNodeId: selId,
      });
    } catch {
      // ignore transient iframe reload
    }
  }, []);

  // 拉取远程页面元数据与草稿
  const fetchPageDetail = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/pages/${DEFAULT_SLUG}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as PageMeta & { draftSchema: PageData };
      setPageMeta(data);
      setGrayRatioInput(data.grayRatio);
      setSelectedGrayReleaseId(data.grayReleaseId ?? '');
      editorStore.getState().loadSchema(data.draftSchema);
      void syncFullSchemaToIframe(data.draftSchema, null);
      setStatusMsg(`已同步线上活动「${data.title}」(slug: /p/${data.slug})`);
    } catch {
      setStatusMsg('离线本地演练模式（启动 core-server 后自动同步数据库）');
    }
  }, [syncFullSchemaToIframe]);

  const fetchFunnel = useCallback(async (pageId: string) => {
    try {
      const res = await fetch(`${API_BASE}/telemetry/funnel/${pageId}`);
      if (res.ok) {
        const json = (await res.json()) as { buckets: FunnelBucket[] };
        setFunnelBuckets(json.buckets);
      }
    } catch {
      // ignore
    }
  }, []);

  // 初始化跨窗口 RPC 桥与增量 Patch 自动转发
  useEffect(() => {
    const bridge = new CanvasRpcBridge({
      selfWindow: window,
      getPeerWindow: () => iframeRef.current?.contentWindow,
      expectedOrigin: window.location.origin,
    });
    bridgeRef.current = bridge;

    bridge.onEvent('CANVAS_READY', () => {
      canvasReadyRef.current = true;
      const st = editorStore.getState();
      void syncFullSchemaToIframe(st.schema, st.selectedNodeId);
    });

    bridge.onEvent<{ nodeId: NodeId }>('NODE_CLICKED', ({ nodeId }) => {
      editorStore.getState().selectNode(nodeId);
    });

    bridge.onEvent<BoundingRectPayload>('SYNC_RECT', (rect) => {
      setBoundingRect(rect);
    });

    bridge.onEvent('CLEAR_RECT', () => {
      setBoundingRect(null);
    });

    const unsubPatch = editorStore.getState().subscribePatch((patch) => {
      bridge.emit('APPLY_PATCH', patch);
    });

    void fetchPageDetail();

    return () => {
      unsubPatch();
      bridge.destroy();
      bridgeRef.current = null;
    };
  }, [fetchPageDetail, syncFullSchemaToIframe]);

  // 选中节点变化时同步通知 iframe 重算包围盒
  useEffect(() => {
    if (!selectedNodeId) {
      setBoundingRect(null);
    }
    bridgeRef.current?.emit('SELECT_NODE', { nodeId: selectedNodeId });
  }, [selectedNodeId]);

  // 全局键盘快捷键 Ctrl/Cmd+Z & Ctrl/Cmd+Shift+Z
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isEditingInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          editorStore.getState().redo();
        } else {
          editorStore.getState().undo();
        }
        return;
      }

      if (!isEditingInput && (e.key === 'Backspace' || e.key === 'Delete')) {
        const sel = editorStore.getState().selectedNodeId;
        if (sel && sel !== 'root') {
          e.preventDefault();
          editorStore.getState().removeNode(sel);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (activeTab === 'telemetry' && pageMeta?.id) {
      void fetchFunnel(pageMeta.id);
    }
  }, [activeTab, pageMeta?.id, fetchFunnel]);

  const handleSaveDraft = async () => {
    try {
      const res = await fetch(`${API_BASE}/pages/${DEFAULT_SLUG}/draft`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schema: editorStore.getState().schema }),
      });
      if (!res.ok) throw new Error(await res.text());
      setStatusMsg('✅ 草稿已通过双向扁平树图校验并落库保存！');
    } catch (err) {
      setStatusMsg(`❌ 保存失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handlePublishRelease = async (asGray: boolean) => {
    try {
      await handleSaveDraft();
      const res = await fetch(`${API_BASE}/pages/${DEFAULT_SLUG}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asGray,
          grayRatio: asGray ? Math.max(20, grayRatioInput || 30) : undefined,
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      const created = (await res.json()) as { versionNum: number };
      await fetchPageDetail();
      setStatusMsg(
        asGray
          ? `🧪 已冻结发布 v${created.versionNum} 为灰度实验版本，并异步生成 L3 静态容灾快照！`
          : `🚀 已正式全量发布 v${created.versionNum}，Redis Pub/Sub 已毫秒级清空全节点 L1 缓存！`,
      );
    } catch (err) {
      setStatusMsg(`❌ 发布失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleUpdateGray = async () => {
    try {
      const res = await fetch(`${API_BASE}/pages/${DEFAULT_SLUG}/gray`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grayReleaseId: selectedGrayReleaseId || null,
          grayRatio: grayRatioInput,
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      await fetchPageDetail();
      setStatusMsg(`⚖️ 灰度策略已生效：${grayRatioInput}% UID 哈希流量已切入灰度快照！`);
    } catch (err) {
      setStatusMsg(`❌ 灰度更新失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRollback = async (releaseId: string, versionNum: number) => {
    try {
      const res = await fetch(`${API_BASE}/pages/${DEFAULT_SLUG}/rollback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ releaseId }),
      });
      if (!res.ok) throw new Error(await res.text());
      await fetchPageDetail();
      setStatusMsg(`⚡ 秒级回滚完成！流量指针已切回 v${versionNum}，Redis 广播已刷空全集群缓存！`);
    } catch (err) {
      setStatusMsg(`❌ 回滚失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleAiGenerate = async () => {
    if (!aiPrompt.trim() || aiGenerating) return;
    setAiGenerating(true);
    setStatusMsg('🤖 AI 正在流式生成扁平树节点并执行实时 Zod 校验...');
    try {
      const { addedCount } = await streamAiCampaignIntoStore({
        apiBase: API_BASE,
        prompt: aiPrompt,
        store: editorStore,
        onProgress: (msg) => setStatusMsg(`🤖 ${msg}`),
      });
      const latestSchema = editorStore.getState().schema;
      await syncFullSchemaToIframe(latestSchema, null);
      setStatusMsg(`✨ AI 流式搭建完成，共实时校验挂载 ${addedCount} 个营销组件！`);
    } catch (err) {
      setStatusMsg(`❌ AI 生成异常: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAiGenerating(false);
    }
  };

  const selectedNode = selectedNodeId ? schema.nodes[selectedNodeId] : schema.nodes[schema.rootId];
  const rootChildren = schema.nodes[schema.rootId]?.childrenIds ?? [];

  const moveSelectedSibling = (delta: -1 | 1) => {
    if (!selectedNode || !selectedNode.parentId) return;
    const parent = schema.nodes[selectedNode.parentId];
    if (!parent) return;
    const idx = parent.childrenIds.indexOf(selectedNode.id);
    const nextIdx = idx + delta;
    if (idx === -1 || nextIdx < 0 || nextIdx >= parent.childrenIds.length) return;
    editorStore.getState().moveNode(selectedNode.id, parent.id, nextIdx);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', overflow: 'hidden' }}>
      {/* Top Header */}
      <header
        style={{
          height: '56px',
          backgroundColor: '#0f172a',
          color: '#f8fafc',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 20px',
          borderBottom: '1px solid #1e293b',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div style={{ fontWeight: 800, fontSize: '16px', letterSpacing: '-0.3px' }}>
            ⚡ Flash Campaign Engine
          </div>
          <div style={{ display: 'flex', gap: '6px', background: '#1e293b', padding: '4px', borderRadius: '8px' }}>
            {(
              [
                ['builder', '🎨 沙箱搭建台'],
                ['release', '🚀 版本灰度与回滚'],
                ['telemetry', '📊 性能与转化漏斗'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                style={{
                  border: 'none',
                  borderRadius: '6px',
                  padding: '6px 12px',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  backgroundColor: activeTab === key ? '#e02e24' : 'transparent',
                  color: '#ffffff',
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <span style={{ fontSize: '12px', color: '#94a3b8' }}>{statusMsg}</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            disabled={undoCount === 0}
            onClick={() => editorStore.getState().undo()}
            style={{
              padding: '6px 10px',
              borderRadius: '6px',
              border: '1px solid #334155',
              background: '#1e293b',
              color: undoCount > 0 ? '#f8fafc' : '#64748b',
              fontSize: '12px',
              cursor: undoCount > 0 ? 'pointer' : 'not-allowed',
            }}
          >
            ↩ 撤销 ({undoCount})
          </button>
          <button
            type="button"
            disabled={redoCount === 0}
            onClick={() => editorStore.getState().redo()}
            style={{
              padding: '6px 10px',
              borderRadius: '6px',
              border: '1px solid #334155',
              background: '#1e293b',
              color: redoCount > 0 ? '#f8fafc' : '#64748b',
              fontSize: '12px',
              cursor: redoCount > 0 ? 'pointer' : 'not-allowed',
            }}
          >
            ↪ 重做 ({redoCount})
          </button>
          <button
            type="button"
            onClick={handleSaveDraft}
            style={{
              padding: '6px 12px',
              borderRadius: '6px',
              border: '1px solid #475569',
              background: '#334155',
              color: '#ffffff',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            保存草稿
          </button>
          <button
            type="button"
            onClick={() => handlePublishRelease(false)}
            style={{
              padding: '6px 14px',
              borderRadius: '6px',
              border: 'none',
              background: '#e02e24',
              color: '#ffffff',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            立即发布上线
          </button>
          <a
            href={`${RENDER_ENGINE_BASE}/p/${DEFAULT_SLUG}`}
            target="_blank"
            rel="noreferrer"
            style={{
              padding: '6px 12px',
              borderRadius: '6px',
              background: '#0284c7',
              color: '#ffffff',
              fontSize: '12px',
              fontWeight: 600,
              textDecoration: 'none',
            }}
          >
            打开 C 端秒开页 ↗
          </a>
        </div>
      </header>

      {/* Tab 1: Visual Builder (Keep iframe mounted across tabs so state never reloads) */}
      <div
        style={{
          display: activeTab === 'builder' ? 'grid' : 'none',
          gridTemplateColumns: '300px 1fr 340px',
          flex: 1,
          minHeight: 0,
        }}
      >
        {/* Left Column: Material Palette + AI Generator + Flat Node Outline */}
        <aside
          style={{
            backgroundColor: '#ffffff',
            borderRight: '1px solid #e2e8f0',
            padding: '16px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '20px',
          }}
        >
          <div>
            <div style={{ fontSize: '13px', fontWeight: 700, marginBottom: '10px', color: '#334155' }}>
              📦 双端同构营销物料库
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              {(
                [
                  ['Banner', '🖼️ 防抖头图'],
                  ['Countdown', '⏱️ 零漂移倒计时'],
                  ['CouponCard', '🧧 秒杀神券'],
                  ['ProductGrid', '🛍️ 商品宫格'],
                ] as const
              ).map(([type, label]) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => {
                    const firstCouponId = pageMeta?.coupons?.[0]?.id;
                    const node = createMaterialPreset(type, firstCouponId);
                    editorStore.getState().addNode('root', node);
                    editorStore.getState().selectNode(node.id);
                  }}
                  style={{
                    padding: '10px 8px',
                    borderRadius: '8px',
                    border: '1px solid #cbd5e1',
                    backgroundColor: '#f8fafc',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div
            style={{
              padding: '12px',
              borderRadius: '10px',
              background: 'linear-gradient(135deg, #eff6ff 0%, #f5f3ff 100%)',
              border: '1px solid #c7d2fe',
            }}
          >
            <div style={{ fontSize: '13px', fontWeight: 700, color: '#3730a3', marginBottom: '8px' }}>
              ✨ AI 流式活动页生成（NDJSON 状态机）
            </div>
            <textarea
              rows={4}
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              style={{
                width: '100%',
                borderRadius: '6px',
                border: '1px solid #cbd5e1',
                padding: '8px',
                fontSize: '12px',
                resize: 'vertical',
              }}
            />
            <button
              type="button"
              disabled={aiGenerating}
              onClick={handleAiGenerate}
              style={{
                marginTop: '8px',
                width: '100%',
                padding: '8px',
                borderRadius: '6px',
                border: 'none',
                backgroundColor: '#4f46e5',
                color: '#ffffff',
                fontSize: '12px',
                fontWeight: 700,
                cursor: aiGenerating ? 'wait' : 'pointer',
              }}
            >
              {aiGenerating ? '正在流式校验上屏...' : '一键流式生成会场'}
            </button>
          </div>

          <div>
            <div style={{ fontSize: '13px', fontWeight: 700, marginBottom: '8px', color: '#334155' }}>
              🌳 扁平树节点索引 ({Object.keys(schema.nodes).length} nodes)
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <div
                onClick={() => editorStore.getState().selectNode('root')}
                style={{
                  padding: '6px 10px',
                  borderRadius: '6px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  backgroundColor:
                    selectedNodeId === 'root' || selectedNodeId === null ? '#fee2e2' : '#f8fafc',
                }}
              >
                📄 PageRoot (root)
              </div>
              {rootChildren.map((id, idx) => {
                const n = schema.nodes[id];
                if (!n) return null;
                return (
                  <div
                    key={id}
                    onClick={() => editorStore.getState().selectNode(id)}
                    style={{
                      padding: '6px 10px 6px 20px',
                      borderRadius: '6px',
                      fontSize: '12px',
                      cursor: 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                      backgroundColor: selectedNodeId === id ? '#dbeafe' : '#f8fafc',
                    }}
                  >
                    <span>
                      {idx + 1}. {n.type}
                    </span>
                    <code style={{ fontSize: '10px', color: '#64748b' }}>{id.slice(0, 10)}</code>
                  </div>
                );
              })}
            </div>
          </div>
        </aside>

        {/* Center Column: Mobile Viewport Sandboxed iframe + Live BoundingBox Overlay */}
        <main
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
            overflow: 'auto',
            backgroundColor: '#e2e8f0',
          }}
        >
          <div style={{ fontSize: '12px', color: '#475569', marginBottom: '8px' }}>
            移动端独立视口沙箱（375 × 720 · `postMessage` Promise RPC 隔离通信）
          </div>
          <div
            style={{
              position: 'relative',
              width: '375px',
              height: '720px',
              borderRadius: '28px',
              border: '10px solid #0f172a',
              backgroundColor: '#ffffff',
              boxShadow: '0 20px 40px rgba(15, 23, 42, 0.2)',
              overflow: 'hidden',
              flexShrink: 0,
            }}
          >
            <iframe
              ref={iframeRef}
              title="Mobile Campaign Sandbox"
              src="/?canvas=1"
              style={{
                width: '100%',
                height: '100%',
                border: 'none',
                display: 'block',
              }}
            />

            {/* Host-Side Real-Time Bounding Box Highlight Overlay */}
            {boundingRect && selectedNode && selectedNode.id !== 'root' && (
              <div
                style={{
                  position: 'absolute',
                  top: `${boundingRect.top}px`,
                  left: `${boundingRect.left}px`,
                  width: `${boundingRect.width}px`,
                  height: `${boundingRect.height}px`,
                  border: '2px solid #2563eb',
                  backgroundColor: 'rgba(37, 99, 235, 0.05)',
                  pointerEvents: 'none',
                  boxSizing: 'border-box',
                  zIndex: 10,
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    top: boundingRect.top < 28 ? '2px' : '-26px',
                    right: '2px',
                    display: 'flex',
                    gap: '4px',
                    backgroundColor: '#2563eb',
                    color: '#ffffff',
                    padding: '2px 6px',
                    borderRadius: '4px',
                    fontSize: '11px',
                    fontWeight: 600,
                    pointerEvents: 'auto',
                  }}
                >
                  <span>{selectedNode.type}</span>
                  <button
                    type="button"
                    onClick={() => moveSelectedSibling(-1)}
                    style={{ border: 'none', background: 'transparent', color: '#fff', cursor: 'pointer', padding: '0 3px' }}
                    title="上移"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    onClick={() => moveSelectedSibling(1)}
                    style={{ border: 'none', background: 'transparent', color: '#fff', cursor: 'pointer', padding: '0 3px' }}
                    title="下移"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    onClick={() => editorStore.getState().removeNode(selectedNode.id)}
                    style={{ border: 'none', background: 'transparent', color: '#fecaca', cursor: 'pointer', padding: '0 3px' }}
                    title="删除节点"
                  >
                    ✕
                  </button>
                </div>
              </div>
            )}
          </div>
        </main>

        {/* Right Column: Precision Property Inspector (500ms History Coalescing) */}
        <aside
          style={{
            backgroundColor: '#ffffff',
            borderLeft: '1px solid #e2e8f0',
            padding: '16px',
            overflowY: 'auto',
          }}
        >
          <div style={{ fontSize: '14px', fontWeight: 700, marginBottom: '4px' }}>
            ⚙️ 属性配置面板
          </div>
          <div style={{ fontSize: '11px', color: '#64748b', marginBottom: '16px' }}>
            连续打字 0 延迟上屏，500ms 窗口内自动合并为 1 步撤销历史
          </div>

          {selectedNode && selectedNode.type === 'PageRoot' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <label style={{ fontSize: '12px', fontWeight: 600 }}>
                页面标题
                <input
                  type="text"
                  value={selectedNode.props.title}
                  onChange={(e) =>
                    editorStore.getState().updateNodeProps(selectedNode.id, { title: e.target.value })
                  }
                  style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                />
              </label>
              <label style={{ fontSize: '12px', fontWeight: 600 }}>
                页面背景色
                <input
                  type="text"
                  value={selectedNode.props.backgroundColor}
                  onChange={(e) =>
                    editorStore
                      .getState()
                      .updateNodeProps(selectedNode.id, { backgroundColor: e.target.value })
                  }
                  style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                />
              </label>
            </div>
          )}

          {selectedNode && selectedNode.type === 'Banner' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <label style={{ fontSize: '12px', fontWeight: 600 }}>
                海报图片 URL
                <input
                  type="text"
                  value={selectedNode.props.imageUrl}
                  onChange={(e) =>
                    editorStore
                      .getState()
                      .updateNodeProps(selectedNode.id, { imageUrl: e.target.value })
                  }
                  style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                />
              </label>
              <label style={{ fontSize: '12px', fontWeight: 600 }}>
                宽高比 aspectRatio（防首屏 CLS 布局抖动）
                <input
                  type="number"
                  step="0.1"
                  min="0.3"
                  value={selectedNode.props.aspectRatio}
                  onChange={(e) =>
                    editorStore.getState().updateNodeProps(selectedNode.id, {
                      aspectRatio: Math.max(0.2, Number(e.target.value) || 2),
                    })
                  }
                  style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                />
              </label>
            </div>
          )}

          {selectedNode && selectedNode.type === 'Countdown' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <label style={{ fontSize: '12px', fontWeight: 600 }}>
                引导文案
                <input
                  type="text"
                  value={selectedNode.props.prefixText}
                  onChange={(e) =>
                    editorStore
                      .getState()
                      .updateNodeProps(selectedNode.id, { prefixText: e.target.value })
                  }
                  style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                />
              </label>
              <label style={{ fontSize: '12px', fontWeight: 600 }}>
                目标时间戳 (ms)
                <input
                  type="number"
                  value={selectedNode.props.targetTime}
                  onChange={(e) =>
                    editorStore.getState().updateNodeProps(selectedNode.id, {
                      targetTime: Number(e.target.value) || Date.now() + 3600_000,
                    })
                  }
                  style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                />
              </label>
            </div>
          )}

          {selectedNode && selectedNode.type === 'CouponCard' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <label style={{ fontSize: '12px', fontWeight: 600 }}>
                绑定后端优惠券 ID
                {pageMeta?.coupons && pageMeta.coupons.length > 0 ? (
                  <select
                    value={selectedNode.props.couponId}
                    onChange={(e) => {
                      const found = pageMeta.coupons.find((c) => c.id === e.target.value);
                      if (found) {
                        editorStore.getState().updateNodeProps(selectedNode.id, {
                          couponId: found.id,
                          title: found.title,
                          discountCents: found.discountCents,
                          thresholdCents: found.thresholdCents,
                        });
                      } else {
                        editorStore
                          .getState()
                          .updateNodeProps(selectedNode.id, { couponId: e.target.value });
                      }
                    }}
                    style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                  >
                    {pageMeta.coupons.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title} (库存 {c.remainingStock}/{c.totalStock})
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={selectedNode.props.couponId}
                    onChange={(e) =>
                      editorStore
                        .getState()
                        .updateNodeProps(selectedNode.id, { couponId: e.target.value })
                    }
                    style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                  />
                )}
              </label>
              <label style={{ fontSize: '12px', fontWeight: 600 }}>
                券标题
                <input
                  type="text"
                  value={selectedNode.props.title}
                  onChange={(e) =>
                    editorStore.getState().updateNodeProps(selectedNode.id, { title: e.target.value })
                  }
                  style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                />
              </label>
              <label style={{ fontSize: '12px', fontWeight: 600 }}>
                立减面额（元 → 自动以 Math.round 转整数分存储）
                <input
                  type="number"
                  step="0.01"
                  value={centsToYuan(selectedNode.props.discountCents, { trimTrailingZeros: true })}
                  onChange={(e) =>
                    editorStore.getState().updateNodeProps(selectedNode.id, {
                      discountCents: Math.max(1, yuanToCents(e.target.value || 0)),
                    })
                  }
                  style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                />
              </label>
              <label style={{ fontSize: '12px', fontWeight: 600 }}>
                满减门槛（元，0 代表无门槛）
                <input
                  type="number"
                  step="0.01"
                  value={centsToYuan(selectedNode.props.thresholdCents, { trimTrailingZeros: true })}
                  onChange={(e) =>
                    editorStore.getState().updateNodeProps(selectedNode.id, {
                      thresholdCents: Math.max(0, yuanToCents(e.target.value || 0)),
                    })
                  }
                  style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                />
              </label>
              <label style={{ fontSize: '12px', fontWeight: 600 }}>
                按钮文案
                <input
                  type="text"
                  value={selectedNode.props.buttonText}
                  onChange={(e) =>
                    editorStore
                      .getState()
                      .updateNodeProps(selectedNode.id, { buttonText: e.target.value })
                  }
                  style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                />
              </label>
            </div>
          )}

          {selectedNode && selectedNode.type === 'ProductGrid' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <label style={{ fontSize: '12px', fontWeight: 600 }}>
                宫格列数
                <select
                  value={selectedNode.props.columns}
                  onChange={(e) =>
                    editorStore.getState().updateNodeProps(selectedNode.id, {
                      columns: Number(e.target.value) as 1 | 2 | 3,
                    })
                  }
                  style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                >
                  <option value={1}>单列大图 (1 列)</option>
                  <option value={2}>双列瀑布 (2 列)</option>
                  <option value={3}>三列紧凑 (3 列)</option>
                </select>
              </label>
              <div style={{ fontSize: '12px', color: '#475569' }}>
                共包含 {selectedNode.props.items.length} 个商品项
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* Tab 2: Version Snapshot, UID Gray Traffic Splitting & 0.1ms Instant Rollback */}
      {activeTab === 'release' && (
        <div style={{ flex: 1, overflowY: 'auto', padding: '28px', maxWidth: '960px', margin: '0 auto', width: '100%' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px', marginBottom: '24px' }}>
            <div style={{ background: '#ffffff', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
              <h3 style={{ margin: '0 0 12px 0', fontSize: '16px' }}>📌 线上流量指针与灰度配置</h3>
              <p style={{ fontSize: '13px', color: '#475569', margin: '0 0 14px 0' }}>
                基于用户 `flash_uid` Cookie 执行 `MurmurHash3(slug:uid) % 100` 一致性分桶，确保同一用户刷新页面稳定命中同一版本。
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <label style={{ fontSize: '12px', fontWeight: 600 }}>
                  选择灰度实验目标版本
                  <select
                    value={selectedGrayReleaseId}
                    onChange={(e) => setSelectedGrayReleaseId(e.target.value)}
                    style={{ width: '100%', marginTop: '4px', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                  >
                    <option value="">关闭灰度（100% 走正式版本）</option>
                    {pageMeta?.releases.map((r) => (
                      <option key={r.id} value={r.id}>
                        v{r.versionNum} ({r.id === pageMeta.activeReleaseId ? '当前正式版' : '历史/实验快照'})
                      </option>
                    ))}
                  </select>
                </label>
                <label style={{ fontSize: '12px', fontWeight: 600 }}>
                  灰度放量比例：{grayRatioInput}%
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={grayRatioInput}
                    onChange={(e) => setGrayRatioInput(Number(e.target.value))}
                    style={{ width: '100%', marginTop: '6px' }}
                  />
                </label>
                <div style={{ display: 'flex', gap: '10px' }}>
                  <button
                    type="button"
                    onClick={handleUpdateGray}
                    style={{
                      padding: '8px 14px',
                      borderRadius: '6px',
                      border: 'none',
                      backgroundColor: '#2563eb',
                      color: '#fff',
                      fontWeight: 600,
                      fontSize: '13px',
                      cursor: 'pointer',
                    }}
                  >
                    保存灰度分流规则
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePublishRelease(true)}
                    style={{
                      padding: '8px 14px',
                      borderRadius: '6px',
                      border: '1px solid #4f46e5',
                      backgroundColor: '#eef2ff',
                      color: '#4338ca',
                      fontWeight: 600,
                      fontSize: '13px',
                      cursor: 'pointer',
                    }}
                  >
                    将当前草稿发布为新灰度版
                  </button>
                </div>
              </div>
            </div>

            <div style={{ background: '#ffffff', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
              <h3 style={{ margin: '0 0 12px 0', fontSize: '16px' }}>🛡️ 三级缓存与容灾演练入口</h3>
              <p style={{ fontSize: '13px', color: '#475569', lineHeight: 1.6 }}>
                每次发布版本时，服务端会自动预渲染一份纯静态 HTML 落盘。当源站超时（&gt; 800ms）或 Redis/MySQL 故障时，SSR 网关自动降级返回本地静态快照并注入响应头 <code>X-Render-Mode: fallback-static</code>。
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '12px' }}>
                <a
                  href={`${RENDER_ENGINE_BASE}/p/${DEFAULT_SLUG}?uid=user_alpha_01`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ fontSize: '13px', color: '#2563eb', fontWeight: 600 }}
                >
                  🔗 访问 C 端正常 SSR 直出页（携带固定 UID 测灰度分桶）↗
                </a>
                <a
                  href={`${RENDER_ENGINE_BASE}/p/${DEFAULT_SLUG}?simulate_fault=1`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ fontSize: '13px', color: '#dc2626', fontWeight: 600 }}
                >
                  🚨 模拟源站故障：触发 L3 纯静态 HTML 容灾兜底页 (?simulate_fault=1) ↗
                </a>
              </div>
            </div>
          </div>

          <div style={{ background: '#ffffff', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: '16px' }}>📜 不可变历史快照列表（`page_releases`）</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {pageMeta?.releases.map((rel) => {
                const isActive = rel.id === pageMeta.activeReleaseId;
                const isGray = rel.id === pageMeta.grayReleaseId && pageMeta.grayRatio > 0;
                return (
                  <div
                    key={rel.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '12px 16px',
                      borderRadius: '8px',
                      border: isActive ? '2px solid #16a34a' : '1px solid #e2e8f0',
                      backgroundColor: isActive ? '#f0fdf4' : '#f8fafc',
                    }}
                  >
                    <div>
                      <span style={{ fontWeight: 700, fontSize: '14px' }}>Version v{rel.versionNum}</span>
                      {isActive && (
                        <span style={{ marginLeft: '8px', padding: '2px 8px', borderRadius: '99px', background: '#16a34a', color: '#fff', fontSize: '11px' }}>
                          线上正式生效
                        </span>
                      )}
                      {isGray && (
                        <span style={{ marginLeft: '8px', padding: '2px 8px', borderRadius: '99px', background: '#7c3aed', color: '#fff', fontSize: '11px' }}>
                          灰度分流 {pageMeta.grayRatio}%
                        </span>
                      )}
                      <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
                        快照 ID: <code>{rel.id}</code> · L3 静态兜底: <code>{rel.staticHtmlPath ?? '已就绪'}</code>
                      </div>
                    </div>
                    {!isActive && (
                      <button
                        type="button"
                        onClick={() => handleRollback(rel.id, rel.versionNum)}
                        style={{
                          padding: '6px 12px',
                          borderRadius: '6px',
                          border: '1px solid #dc2626',
                          background: '#fef2f2',
                          color: '#dc2626',
                          fontWeight: 700,
                          fontSize: '12px',
                          cursor: 'pointer',
                        }}
                      >
                        ⚡ 秒级回滚至此版本
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: Telemetry & Gray Funnel Comparison Dashboard */}
      {activeTab === 'telemetry' && (
        <div style={{ flex: 1, overflowY: 'auto', padding: '28px', maxWidth: '960px', margin: '0 auto', width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '18px' }}>📊 端侧 Web Vitals 与灰度版本转化漏斗看板</h3>
              <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
                数据源：`@flash/tracker-sdk` 真实有效曝光（面积 &gt;= 50% 且停留 &gt;= 500ms）+ MySQL 4 列复合索引聚合查询
              </div>
            </div>
            {pageMeta && (
              <button
                type="button"
                onClick={() => fetchFunnel(pageMeta.id)}
                style={{
                  padding: '8px 14px',
                  borderRadius: '6px',
                  border: '1px solid #cbd5e1',
                  background: '#ffffff',
                  cursor: 'pointer',
                  fontWeight: 600,
                  fontSize: '12px',
                }}
              >
                🔄 刷新实时指标
              </button>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: '20px' }}>
            {funnelBuckets.map((b) => {
              const exposeRate = b.pv > 0 ? ((b.expose / b.pv) * 100).toFixed(1) : '0.0';
              const claimRate = b.expose > 0 ? ((b.claim / b.expose) * 100).toFixed(1) : '0.0';
              return (
                <div
                  key={b.releaseId}
                  style={{
                    background: '#ffffff',
                    borderRadius: '12px',
                    padding: '20px',
                    border: '1px solid #e2e8f0',
                  }}
                >
                  <div style={{ fontWeight: 800, fontSize: '15px', marginBottom: '14px' }}>{b.label}</div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', marginBottom: '16px' }}>
                    {[
                      ['PV 访问', b.pv],
                      ['有效曝光', b.expose],
                      ['组件点击', b.click],
                      ['领券成功', b.claim],
                    ].map(([k, v]) => (
                      <div key={String(k)} style={{ background: '#f8fafc', padding: '10px', borderRadius: '8px', textAlign: 'center' }}>
                        <div style={{ fontSize: '11px', color: '#64748b' }}>{k}</div>
                        <div style={{ fontSize: '18px', fontWeight: 800, marginTop: '4px' }}>{v}</div>
                      </div>
                    ))}
                  </div>

                  <div style={{ fontSize: '12px', color: '#334155', marginBottom: '14px' }}>
                    曝光触达率：<strong>{exposeRate}%</strong> · 曝光→领券转化率：<strong>{claimRate}%</strong>
                  </div>

                  <div style={{ borderTop: '1px solid #f1f5f9', paddingTop: '12px', display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
                    {[
                      ['TTFB', b.avgTtfb !== null ? `${b.avgTtfb}ms` : '-'],
                      ['FCP', b.avgFcp !== null ? `${b.avgFcp}ms` : '-'],
                      ['LCP', b.avgLcp !== null ? `${b.avgLcp}ms` : '-'],
                      ['CLS', b.avgCls !== null ? String(b.avgCls) : '0.000'],
                    ].map(([k, v]) => (
                      <div key={String(k)}>
                        <div style={{ fontSize: '11px', color: '#64748b' }}>{k}</div>
                        <div style={{ fontSize: '13px', fontWeight: 700, color: '#0f172a' }}>{v}</div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
