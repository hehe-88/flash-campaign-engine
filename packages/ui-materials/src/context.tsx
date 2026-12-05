import type { NodeId, RuntimeResourceBag } from '@flash/schema-protocol';
import { createContext, useContext } from 'react';

export type { RuntimeResourceBag };

export interface CanvasComponentHighlight {
  title: string;
  badge?: string;
  status?: 'reuse_direct' | 'modify_existing' | 'new_component' | 'static_layout';
}

export interface CampaignRenderContextValue {
  /**
   * 基准毫秒时间戳（SSR 与首帧水合基于此值计算）
   */
  serverNow: number;
  /**
   * 'live'：交互预览态；'canvas'：边界分割与组件检视态
   */
  mode: 'live' | 'canvas';
  selectedNodeId?: NodeId | null;
  /** 画布态下展示的节点名称映射（nodeId -> label） */
  nodeLabels?: Record<NodeId, string>;
  /** 画布态下展示的 Agent 1 识别组件高亮边界 */
  componentHighlights?: Record<NodeId, CanvasComponentHighlight>;
  /** 通用扩展资源字典 */
  resources: RuntimeResourceBag;
  /** 多态预览场景 ID（nodeId -> variantId） */
  previewVariants?: Record<NodeId, string>;
  onSelectNode?: (nodeId: NodeId) => void;
  onTrackClick?: (nodeId: NodeId, meta?: Record<string, unknown>) => void;
}

const defaultContext: CampaignRenderContextValue = {
  serverNow: 0,
  mode: 'live',
  resources: {},
};

export const CampaignRenderContext = createContext<CampaignRenderContextValue>(defaultContext);

export function useCampaignRenderContext(): CampaignRenderContextValue {
  return useContext(CampaignRenderContext);
}

export function useResourceItem<T = Record<string, unknown>>(
  provider: string,
  resourceId: string | undefined,
): T | undefined {
  const ctx = useContext(CampaignRenderContext);
  if (!resourceId) return undefined;
  return ctx.resources[provider]?.[resourceId] as T | undefined;
}
