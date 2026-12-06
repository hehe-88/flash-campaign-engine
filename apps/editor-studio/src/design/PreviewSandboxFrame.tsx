import React, { useEffect, useRef, useState } from 'react';
import {
  PreviewSandboxMessageSchema,
  type PreviewSandboxMessage,
  type RemoteMaterialMeta,
  type WirePageData,
} from '@flash/schema-protocol';

export interface PreviewSandboxFrameProps {
  sandboxOrigin: string;
  pageSchema: WirePageData;
  mode: 'canvas' | 'live';
  selectedNodeId: string | null;
  remoteMaterials: Record<string, RemoteMaterialMeta>;
  onSelectNode?: (nodeId: string | null) => void;
  onMaterialLoadError?: (materialType: string, message: string) => void;
}

/**
 * 独立子域名隔离预览沙箱宿主桥接组件：
 * - iframe 仅开启 sandbox="allow-scripts"（严禁 allow-same-origin），阻断草稿脚本读取后台 Cookie/Storage
 * - 双方严格校验 event.origin 后以强类型 flash-preview/v1 协议通信
 */
export function PreviewSandboxFrame({
  sandboxOrigin,
  pageSchema,
  mode,
  selectedNodeId,
  remoteMaterials,
  onSelectNode,
  onMaterialLoadError,
}: PreviewSandboxFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [ready, setReady] = useState(false);
  const normalizedOrigin = sandboxOrigin.replace(/\/$/, '');

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (event.origin !== 'null' && event.origin !== normalizedOrigin) return;
      const parsed = PreviewSandboxMessageSchema.safeParse(event.data);
      if (!parsed.success) return;

      const msg = parsed.data;
      if (msg.kind === 'PREVIEW_READY') {
        setReady(true);
      } else if (msg.kind === 'NODE_SELECTED') {
        onSelectNode?.(msg.nodeId);
      } else if (msg.kind === 'MATERIAL_LOAD_ERROR') {
        onMaterialLoadError?.(msg.materialType, msg.message);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [normalizedOrigin, onSelectNode, onMaterialLoadError]);

  useEffect(() => {
    if (!ready || !iframeRef.current?.contentWindow) return;
    const payload: PreviewSandboxMessage = {
      protocol: 'flash-preview/v1',
      kind: 'SYNC_PAGE_STATE',
      pageSchema,
      mode,
      selectedNodeId,
      remoteMaterials,
    };
    // sandbox="allow-scripts"（无 allow-same-origin）会使 iframe 拥有 opaque "null" origin，
    // 已锁定向本 iframeRef.current.contentWindow 发送，使用 '*' 避免被目标 origin 静默拦截。
    iframeRef.current.contentWindow.postMessage(payload, '*');
  }, [ready, pageSchema, mode, selectedNodeId, remoteMaterials]);

  return (
    <iframe
      ref={iframeRef}
      title="Flash Preview Sandbox"
      src={`${normalizedOrigin}/canvas`}
      sandbox="allow-scripts"
      style={{
        width: '100%',
        height: '100%',
        minHeight: 640,
        border: 'none',
        background: '#f8fafc',
      }}
    />
  );
}
