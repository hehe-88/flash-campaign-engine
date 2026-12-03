import { type CouponCardProps, type NodeId, centsToYuan } from '@flash/schema-protocol';
import React, { memo, useRef, useState } from 'react';
import { useCampaignRenderContext } from '../context.js';

export interface CouponCardMaterialProps {
  nodeId: NodeId;
  props: CouponCardProps;
}

/**
 * 高并发秒杀领券物料（联动核心壁垒模块 3）：
 * 1. 客户端按钮 Pending 互斥锁（`inFlightRef` 同步防连点穿透 React 异步批量状态更新）；
 * 2. 单次点击生命周期复用同一个 `Idempotency-Key`，配合后端 Redis `SET NX EX 60` 防弱网重试重复扣减；
 * 3. 金额统一通过 `centsToYuan` 将整数「分」渲染为「元」，0 精度误差。
 */
export const CouponCardMaterial = memo(function CouponCardMaterial({
  nodeId,
  props,
}: CouponCardMaterialProps) {
  const { mode, couponMap, onClaimCoupon, onTrackClick } = useCampaignRenderContext();
  const runtime = couponMap?.[props.couponId];

  const [pending, setPending] = useState(false);
  const [claimed, setClaimed] = useState(Boolean(runtime?.claimed));
  const [stock, setStock] = useState<number | undefined>(runtime?.remainingStock);
  const [feedback, setFeedback] = useState<string | null>(null);

  // 同步锁 + 当前请求幂等键缓存（支持弱网重试复用同一幂等键）
  const inFlightRef = useRef(false);
  const idempotencyKeyRef = useRef<string | null>(null);

  const isSoldOut = stock !== undefined && stock <= 0;

  const handleClaim = async (e: React.MouseEvent) => {
    if (mode === 'canvas') {
      // 画布编辑态交由外层选中组件，不发起真实领券请求
      return;
    }
    e.stopPropagation();

    if (inFlightRef.current || claimed || isSoldOut) return;
    inFlightRef.current = true;
    setPending(true);
    setFeedback(null);

    onTrackClick?.(nodeId, { couponId: props.couponId });

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = `idem_${props.couponId}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    }

    try {
      if (onClaimCoupon) {
        const res = await onClaimCoupon(props.couponId, idempotencyKeyRef.current);
        if (res.remainingStock !== undefined) {
          setStock(res.remainingStock);
        }
        if (res.status === 'CLAIMED' || res.status === 'IDEMPOTENT_REPLAY' || res.status === 'ALREADY_CLAIMED') {
          setClaimed(true);
          idempotencyKeyRef.current = null;
        }
        setFeedback(res.message);
      }
    } catch {
      // 网络异常时保留 idempotencyKeyRef.current，允许用户点击重试时携带相同幂等键
      setFeedback('网络拥挤，请重试');
    } finally {
      inFlightRef.current = false;
      setPending(false);
    }
  };

  const discountDisplay = centsToYuan(props.discountCents, { trimTrailingZeros: true });
  const thresholdDisplay =
    props.thresholdCents === 0
      ? '无门槛立减'
      : `满 ¥${centsToYuan(props.thresholdCents, { trimTrailingZeros: true })} 可用`;

  const buttonLabel = claimed
    ? '已领取'
    : isSoldOut
      ? '已抢光'
      : pending
        ? '疯抢中...'
        : props.buttonText;

  return (
    <div style={{ padding: '8px 12px' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: 'linear-gradient(135deg, #fff5f5 0%, #ffe3e3 100%)',
          border: '1px solid #ffc9c9',
          borderRadius: '12px',
          padding: '14px 16px',
          boxShadow: '0 2px 8px rgba(224, 46, 36, 0.08)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <div style={{ color: '#e02e24', textAlign: 'center', minWidth: '68px' }}>
            <div style={{ fontSize: '13px', fontWeight: 700 }}>
              ¥<span style={{ fontSize: '28px', lineHeight: 1 }}>{discountDisplay}</span>
            </div>
            <div style={{ fontSize: '11px', color: '#c92a2a', marginTop: '4px' }}>
              {thresholdDisplay}
            </div>
          </div>
          <div>
            <div style={{ fontSize: '15px', fontWeight: 700, color: '#212529' }}>{props.title}</div>
            <div style={{ fontSize: '12px', color: '#868e96', marginTop: '4px' }}>
              {stock !== undefined ? `剩余库存 ${stock} 张` : '限时限量秒杀神券'}
              {feedback ? ` · ${feedback}` : ''}
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={mode === 'live' && (pending || claimed || isSoldOut)}
          onClick={handleClaim}
          style={{
            border: 'none',
            borderRadius: '999px',
            padding: '8px 16px',
            fontSize: '13px',
            fontWeight: 700,
            cursor: mode === 'canvas' || (!pending && !claimed && !isSoldOut) ? 'pointer' : 'not-allowed',
            backgroundColor: claimed || isSoldOut ? '#adb5bd' : '#e02e24',
            color: '#ffffff',
            transition: 'opacity 0.15s ease',
            whiteSpace: 'nowrap',
          }}
        >
          {buttonLabel}
        </button>
      </div>
    </div>
  );
});
