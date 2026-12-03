import type { NodeId } from '@flash/schema-protocol';
import { createContext, useContext } from 'react';

export interface CouponRuntimeInfo {
  remainingStock?: number;
  totalStock?: number;
  claimed?: boolean;
}

export interface ClaimResult {
  ok: boolean;
  status: 'CLAIMED' | 'ALREADY_CLAIMED' | 'OUT_OF_STOCK' | 'IDEMPOTENT_REPLAY' | 'ERROR';
  message: string;
  remainingStock?: number;
}

export interface CampaignRenderContextValue {
  /**
   * 服务端下发的权威基准毫秒时间戳（SSR 与首帧水合严格基于此值计算，根治 Hydration Mismatch #425）
   */
  serverNow: number;
  /**
   * 'live'：C 端真实营销活动页；'canvas'：B 端 iframe 沙箱搭建预览态
   */
  mode: 'live' | 'canvas';
  selectedNodeId?: NodeId | null;
  couponMap?: Record<string, CouponRuntimeInfo>;
  onSelectNode?: (nodeId: NodeId) => void;
  onClaimCoupon?: (couponId: string, idempotencyKey: string) => Promise<ClaimResult>;
  onTrackClick?: (nodeId: NodeId, meta?: Record<string, unknown>) => void;
}

const defaultContext: CampaignRenderContextValue = {
  serverNow: 0,
  mode: 'live',
};

export const CampaignRenderContext = createContext<CampaignRenderContextValue>(defaultContext);

export function useCampaignRenderContext(): CampaignRenderContextValue {
  return useContext(CampaignRenderContext);
}
