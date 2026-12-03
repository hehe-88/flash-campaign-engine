import type { BannerProps, NodeId } from '@flash/schema-protocol';
import React, { memo } from 'react';
import { useCampaignRenderContext } from '../context.js';

export interface BannerMaterialProps {
  nodeId: NodeId;
  props: BannerProps;
}

/**
 * 防 CLS（Cumulative Layout Shift）头图组件：
 * 利用 Schema 强制约束的 `aspectRatio` 在图片字节到达前提前撑开容器高度，实现 0 布局偏移。
 */
export const BannerMaterial = memo(function BannerMaterial({ nodeId, props }: BannerMaterialProps) {
  const { mode, onTrackClick } = useCampaignRenderContext();

  const content = (
    <div
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio: String(props.aspectRatio),
        overflow: 'hidden',
        backgroundColor: '#f3e8e8',
      }}
    >
      <img
        src={props.imageUrl}
        alt="活动主视觉"
        loading="eager"
        decoding="async"
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          display: 'block',
        }}
      />
    </div>
  );

  if (props.linkUrl && mode === 'live') {
    return (
      <a
        href={props.linkUrl}
        onClick={() => onTrackClick?.(nodeId, { linkUrl: props.linkUrl })}
        style={{ display: 'block', textDecoration: 'none' }}
      >
        {content}
      </a>
    );
  }

  return content;
});
