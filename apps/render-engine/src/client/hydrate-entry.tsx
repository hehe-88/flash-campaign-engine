import type { PageData } from '@flash/schema-protocol';
import { FlashTracker } from '@flash/tracker-sdk';
import { type ClaimResult, type CouponRuntimeInfo, PageRenderer } from '@flash/ui-materials';
import React from 'react';
import { hydrateRoot } from 'react-dom/client';

export interface SsrBootState {
  pageId: string;
  releaseId: string;
  slug: string;
  versionNum: number;
  isGray: boolean;
  uid: string;
  serverNow: number;
  apiBase: string;
  schema: PageData;
  couponMap: Record<string, CouponRuntimeInfo>;
}

declare global {
  interface Window {
    __FLASH_SSR_STATE__?: SsrBootState;
  }
}

const boot = window.__FLASH_SSR_STATE__;
const rootEl = document.getElementById('root');

if (boot && rootEl) {
  const tracker = new FlashTracker({
    endpoint: `${boot.apiBase}/telemetry/collect`,
    pageId: boot.pageId,
    releaseId: boot.releaseId,
    userId: boot.uid,
  });

  tracker.trackPV({
    versionNum: boot.versionNum,
    isGray: boot.isGray,
  });
  tracker.observeWebVitals();

  const handleClaimCoupon = async (
    couponId: string,
    idempotencyKey: string,
  ): Promise<ClaimResult> => {
    const res = await fetch(`${boot.apiBase}/coupons/${encodeURIComponent(couponId)}/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        userId: boot.uid,
        idempotencyKey,
      }),
    });

    const data = (await res.json()) as ClaimResult;
    if (data.status === 'CLAIMED') {
      tracker.trackClaim(couponId, data.status);
    }
    return data;
  };

  hydrateRoot(
    rootEl,
    <PageRenderer
      schema={boot.schema}
      serverNow={boot.serverNow}
      mode="live"
      couponMap={boot.couponMap}
      onClaimCoupon={handleClaimCoupon}
      onTrackClick={(nodeId, meta) => tracker.trackClick(nodeId, meta)}
    />,
  );

  // 水合挂载后启动共享 IntersectionObserver 采集 >=50% 面积且 >=500ms 真实有效曝光
  requestAnimationFrame(() => {
    tracker.observeExposures(rootEl);
  });
}
