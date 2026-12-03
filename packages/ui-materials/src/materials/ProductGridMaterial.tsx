import { type NodeId, type ProductGridProps, centsToYuan } from '@flash/schema-protocol';
import React, { memo } from 'react';
import { useCampaignRenderContext } from '../context.js';

export interface ProductGridMaterialProps {
  nodeId: NodeId;
  props: ProductGridProps;
}

export const ProductGridMaterial = memo(function ProductGridMaterial({
  nodeId,
  props,
}: ProductGridMaterialProps) {
  const { onTrackClick } = useCampaignRenderContext();

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${props.columns}, minmax(0, 1fr))`,
        gap: '10px',
        padding: '10px 12px',
      }}
    >
      {props.items.map((item) => (
        <div
          key={item.id}
          onClick={() => onTrackClick?.(nodeId, { skuId: item.id })}
          style={{
            backgroundColor: '#ffffff',
            borderRadius: '10px',
            overflow: 'hidden',
            boxShadow: '0 1px 4px rgba(0, 0, 0, 0.06)',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            style={{
              width: '100%',
              aspectRatio: '1 / 1',
              backgroundColor: '#f8f9fa',
              overflow: 'hidden',
            }}
          >
            <img
              src={item.imageUrl}
              alt={item.name}
              loading="lazy"
              decoding="async"
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                display: 'block',
              }}
            />
          </div>
          <div style={{ padding: '8px 10px', flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
            <div
              style={{
                fontSize: '13px',
                fontWeight: 600,
                color: '#212529',
                lineHeight: '1.4',
                marginBottom: '6px',
              }}
            >
              {item.name}
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
              <span style={{ color: '#e02e24', fontSize: '16px', fontWeight: 800 }}>
                ¥{centsToYuan(item.priceCents, { trimTrailingZeros: true })}
              </span>
              {item.originalPriceCents !== undefined && (
                <span
                  style={{
                    color: '#adb5bd',
                    fontSize: '11px',
                    textDecoration: 'line-through',
                  }}
                >
                  ¥{centsToYuan(item.originalPriceCents, { trimTrailingZeros: true })}
                </span>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
});
