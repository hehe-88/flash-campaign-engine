import type {
  BoundingRectPayload,
  InitSchemaPayload,
  NodeId,
  PageData,
  SchemaPatch,
} from '@flash/schema-protocol';
import { PageRenderer } from '@flash/ui-materials';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CanvasRpcBridge } from '../rpc/canvas-rpc.js';
import { createInitialPage } from '../store/editor-store.js';
import { applyPatch } from '../store/patch-engine.js';

/**
 * 运行在独立 `iframe` (?canvas=1) 内部的移动端纯净画布沙箱：
 * 1. 与后台工作台 CSS 完全隔离，真实模拟 375px 移动端视口；
 * 2. 仅通过 postMessage RPC 接收全量初始化 `INIT_SCHEMA` 与增量 `APPLY_PATCH`；
 * 3. 监听滚动、尺寸变化与选中切换，实时测量 DOM `getBoundingClientRect` 推送给宿主绘制高亮包围盒。
 */
export function CanvasSandboxApp() {
  const [schema, setSchema] = useState<PageData>(() => createInitialPage());
  const [selectedNodeId, setSelectedNodeId] = useState<NodeId | null>(null);
  const bridgeRef = useRef<CanvasRpcBridge | null>(null);
  const selectedIdRef = useRef<NodeId | null>(null);
  selectedIdRef.current = selectedNodeId;

  const syncSelectedRect = useCallback((targetId: NodeId | null) => {
    const bridge = bridgeRef.current;
    if (!bridge) return;

    if (!targetId) {
      bridge.emit('CLEAR_RECT');
      return;
    }

    const el = document.querySelector(`[data-node-id="${targetId}"]`);
    if (!el) {
      bridge.emit('CLEAR_RECT');
      return;
    }

    const rect = el.getBoundingClientRect();
    const payload: BoundingRectPayload = {
      nodeId: targetId,
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
    };
    bridge.emit('SYNC_RECT', payload);
  }, []);

  useEffect(() => {
    const bridge = new CanvasRpcBridge({
      selfWindow: window,
      getPeerWindow: () => window.parent,
      expectedOrigin: window.location.origin,
    });
    bridgeRef.current = bridge;

    bridge.onRequest<InitSchemaPayload, { ok: boolean }>('INIT_SCHEMA', (payload) => {
      setSchema(payload.schema);
      setSelectedNodeId(payload.selectedNodeId);
      requestAnimationFrame(() => syncSelectedRect(payload.selectedNodeId));
      return { ok: true };
    });

    bridge.onEvent<SchemaPatch>('APPLY_PATCH', (patch) => {
      setSchema((prev) => applyPatch(prev, patch));
      requestAnimationFrame(() => syncSelectedRect(selectedIdRef.current));
    });

    bridge.onEvent<{ nodeId: NodeId | null }>('SELECT_NODE', ({ nodeId }) => {
      setSelectedNodeId(nodeId);
      requestAnimationFrame(() => syncSelectedRect(nodeId));
    });

    const onScrollOrResize = () => {
      if (selectedIdRef.current) {
        syncSelectedRect(selectedIdRef.current);
      }
    };

    window.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.addEventListener('resize', onScrollOrResize);

    // 主动通知宿主编辑器：iframe 沙箱已挂载就绪，可下发初始 Schema
    bridge.emit('CANVAS_READY');

    return () => {
      window.removeEventListener('scroll', onScrollOrResize);
      window.removeEventListener('resize', onScrollOrResize);
      bridge.destroy();
      bridgeRef.current = null;
    };
  }, [syncSelectedRect]);

  const handleSelectNode = useCallback(
    (nodeId: NodeId) => {
      setSelectedNodeId(nodeId);
      bridgeRef.current?.emit('NODE_CLICKED', { nodeId });
      requestAnimationFrame(() => syncSelectedRect(nodeId));
    },
    [syncSelectedRect],
  );

  return (
    <PageRenderer
      schema={schema}
      serverNow={Date.now()}
      mode="canvas"
      selectedNodeId={selectedNodeId}
      onSelectNode={handleSelectNode}
    />
  );
}
