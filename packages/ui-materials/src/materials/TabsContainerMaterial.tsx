import type { NodeId, TabsContainerProps } from '@flash/schema-protocol';
import React, { memo, useState } from 'react';
import { useCampaignRenderContext } from '../context.js';

export interface TabsContainerMaterialProps {
  nodeId: NodeId;
  props: TabsContainerProps;
  childSlots: React.ReactNode[];
}

export const TabsContainerMaterial = memo(function TabsContainerMaterial({
  nodeId,
  props,
  childSlots,
}: TabsContainerMaterialProps) {
  const { mode, onTrackClick } = useCampaignRenderContext();
  const safeDefault = Math.min(
    Math.max(0, props.defaultActiveIndex ?? 0),
    Math.max(0, props.tabs.length - 1),
  );
  const [activeIdx, setActiveIdx] = useState<number>(safeDefault);
  const currentIdx = Math.min(activeIdx, Math.max(0, props.tabs.length - 1));
  const activeColor = props.activeColor || '#e02e24';

  const activeChild = childSlots[currentIdx] ?? null;
  const extraChildren = childSlots.slice(props.tabs.length);

  return (
    <div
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
          display: 'flex',
          borderBottom: '1px solid #e2e8f0',
          backgroundColor: '#f8fafc',
          padding: '4px 6px 0',
          gap: '4px',
          overflowX: 'auto',
        }}
      >
        {props.tabs.map((tab, idx) => {
          const isActive = idx === currentIdx;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setActiveIdx(idx);
                if (mode === 'live') {
                  onTrackClick?.(nodeId, { tabId: tab.id, tabIndex: idx });
                }
              }}
              style={{
                flex: 1,
                minWidth: '76px',
                padding: '9px 10px',
                border: 'none',
                borderBottom: isActive ? `3px solid ${activeColor}` : '3px solid transparent',
                backgroundColor: isActive ? '#ffffff' : 'transparent',
                borderTopLeftRadius: '8px',
                borderTopRightRadius: '8px',
                color: isActive ? activeColor : '#475569',
                fontWeight: isActive ? 800 : 600,
                fontSize: '13px',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div style={{ paddingTop: '4px', paddingBottom: '6px' }}>
        {activeChild ? (
          activeChild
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
            {props.tabs[currentIdx]?.label ?? `分栏 ${currentIdx + 1}`} · 空
          </div>
        ) : null}
        {extraChildren}
      </div>
    </div>
  );
});
