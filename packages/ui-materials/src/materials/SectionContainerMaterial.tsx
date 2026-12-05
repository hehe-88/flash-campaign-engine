import type { SectionContainerProps } from '@flash/schema-protocol';
import React, { memo } from 'react';
import { useCampaignRenderContext } from '../context.js';

export interface SectionContainerMaterialProps {
  props: SectionContainerProps;
  children?: React.ReactNode;
  hasChildren: boolean;
}

export const SectionContainerMaterial = memo(function SectionContainerMaterial({
  props,
  children,
  hasChildren,
}: SectionContainerMaterialProps) {
  const { mode } = useCampaignRenderContext();
  const themeColor = props.themeColor || '#e02e24';

  return (
    <section
      style={{
        margin: '10px 10px',
        backgroundColor: '#ffffff',
        borderRadius: '14px',
        boxShadow: '0 2px 10px rgba(15, 23, 42, 0.05)',
        border: '1px solid rgba(15, 23, 42, 0.06)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          padding: '12px 14px 8px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderBottom: '1px solid #f1f5f9',
          background: `linear-gradient(90deg, ${themeColor}12 0%, rgba(255,255,255,0) 85%)`,
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span
              style={{
                display: 'inline-block',
                width: '4px',
                height: '16px',
                borderRadius: '99px',
                backgroundColor: themeColor,
              }}
            />
            <span style={{ fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>
              {props.title}
            </span>
            {props.badgeText && (
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 700,
                  color: '#ffffff',
                  backgroundColor: themeColor,
                  padding: '2px 7px',
                  borderRadius: '999px',
                }}
              >
                {props.badgeText}
              </span>
            )}
          </div>
          {props.subtitle && (
            <div style={{ fontSize: '12px', color: '#64748b', marginTop: '3px', paddingLeft: '12px' }}>
              {props.subtitle}
            </div>
          )}
        </div>
      </div>

      <div style={{ paddingBottom: '6px' }}>
        {hasChildren ? (
          children
        ) : mode === 'canvas' ? (
          <div
            style={{
              margin: '10px 12px',
              padding: '16px',
              borderRadius: '8px',
              border: '1px dashed #cbd5e1',
              color: '#94a3b8',
              fontSize: '12px',
              textAlign: 'center',
            }}
          >
            空区块
          </div>
        ) : null}
      </div>
    </section>
  );
});
