import type { CountdownProps } from '@flash/schema-protocol';
import React, { memo, useEffect, useState } from 'react';
import { useCampaignRenderContext } from '../context.js';

export interface CountdownMaterialProps {
  props: CountdownProps;
}

export interface TimeParts {
  days: string;
  hours: string;
  minutes: string;
  seconds: string;
  ended: boolean;
}

export function formatRemainingMs(remainingMs: number): TimeParts {
  if (remainingMs <= 0) {
    return { days: '00', hours: '00', minutes: '00', seconds: '00', ended: true };
  }
  const totalSeconds = Math.floor(remainingMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    days: pad(days),
    hours: pad(hours),
    minutes: pad(minutes),
    seconds: pad(seconds),
    ended: false,
  };
}

/**
 * 零漂移高精度同构倒计时组件（核心壁垒模块 2.4）：
 * 1. SSR 与客户端首次水合均严格采用 `targetTime - serverNow`，彻底消灭服务端与客户端时钟差异引发的 Hydration Mismatch；
 * 2. 水合完成后采用单调递增时钟 `performance.now()` 计算真实流逝时间（不受用户手动篡改手机系统时间影响）；
 * 3. 动态对齐下一整秒边界（`1000 - (remainingMs % 1000)`）代替固定 `setInterval(1000)`，消除主线程繁忙累积误差；
 * 4. 监听 `visibilitychange`，手机锁屏或切后台唤醒瞬间立即重算校准，杜绝后台节流导致的“慢半拍”。
 */
export const CountdownMaterial = memo(function CountdownMaterial({
  props,
}: CountdownMaterialProps) {
  const { serverNow } = useCampaignRenderContext();
  const accent = props.themeColor || '#e02e24';

  const [remainingMs, setRemainingMs] = useState<number>(() =>
    Math.max(0, props.targetTime - serverNow),
  );

  useEffect(() => {
    const baseServerNow = serverNow > 0 ? serverNow : Date.now();
    const mountPerfNow = performance.now();
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const tick = () => {
      const elapsed = performance.now() - mountPerfNow;
      const calibratedNow = baseServerNow + elapsed;
      const nextRemaining = Math.max(0, props.targetTime - calibratedNow);
      setRemainingMs(nextRemaining);

      if (nextRemaining > 0) {
        // 对齐到下一个整秒跳变边界，防止 setInterval 累积漂移
        const delay = (nextRemaining % 1000) || 1000;
        timerId = setTimeout(tick, delay);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (timerId !== null) clearTimeout(timerId);
        tick();
      }
    };

    tick();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      if (timerId !== null) clearTimeout(timerId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [props.targetTime, serverNow]);

  const parts = formatRemainingMs(remainingMs);

  const badgeStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: '28px',
    height: '28px',
    padding: '0 6px',
    borderRadius: '6px',
    backgroundColor: '#1f1f1f',
    color: '#ffffff',
    fontWeight: 700,
    fontSize: '14px',
    fontVariantNumeric: 'tabular-nums',
  };

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '12px 16px',
        background: `linear-gradient(90deg, ${accent} 0%, #ff6b35 100%)`,
        color: '#ffffff',
      }}
    >
      <span style={{ fontSize: '14px', fontWeight: 600 }}>{props.prefixText}</span>
      {parts.ended ? (
        <span style={{ fontSize: '13px', fontWeight: 600 }}>本场秒杀已结束</span>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px' }}>
          {Number(parts.days) > 0 && (
            <>
              <span style={badgeStyle}>{parts.days}</span>
              <span>天</span>
            </>
          )}
          <span style={badgeStyle}>{parts.hours}</span>
          <span>:</span>
          <span style={badgeStyle}>{parts.minutes}</span>
          <span>:</span>
          <span style={badgeStyle}>{parts.seconds}</span>
        </div>
      )}
    </div>
  );
});
