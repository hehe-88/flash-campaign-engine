import type { ComponentNode, NodeId, PageData } from '@flash/schema-protocol';
import React from 'react';
import {
  CampaignRenderContext,
  type CampaignRenderContextValue,
  useCampaignRenderContext,
} from './context.js';
import { BannerMaterial } from './materials/BannerMaterial.js';
import { CountdownMaterial } from './materials/CountdownMaterial.js';
import { CouponCardMaterial } from './materials/CouponCardMaterial.js';
import { ProductGridMaterial } from './materials/ProductGridMaterial.js';

function nodeStyleToCss(node: ComponentNode): React.CSSProperties {
  const s = node.style;
  if (!s) return {};
  return {
    paddingTop: s.paddingTop !== undefined ? `${s.paddingTop}px` : undefined,
    paddingBottom: s.paddingBottom !== undefined ? `${s.paddingBottom}px` : undefined,
    marginTop: s.marginTop !== undefined ? `${s.marginTop}px` : undefined,
    marginBottom: s.marginBottom !== undefined ? `${s.marginBottom}px` : undefined,
    borderRadius: s.borderRadius !== undefined ? `${s.borderRadius}px` : undefined,
    backgroundColor: s.backgroundColor,
  };
}

interface NodeViewProps {
  schema: PageData;
  nodeId: NodeId;
}

function NodeView({ schema, nodeId }: NodeViewProps) {
  const { mode, onSelectNode } = useCampaignRenderContext();
  const node = schema.nodes[nodeId];
  if (!node) return null;

  const children = node.childrenIds.map((childId) => (
    <NodeView key={childId} schema={schema} nodeId={childId} />
  ));

  if (node.type === 'PageRoot') {
    return (
      <div
        data-node-id={node.id}
        data-node-type={node.type}
        onClick={(e) => {
          if (mode === 'canvas' && e.target === e.currentTarget) {
            onSelectNode?.(node.id);
          }
        }}
        style={{
          minHeight: '100vh',
          width: '100%',
          maxWidth: mode === 'live' ? '480px' : '100%',
          margin: '0 auto',
          backgroundColor: node.props.backgroundColor || '#f5f5f5',
          backgroundImage: node.props.backgroundImage
            ? `url(${node.props.backgroundImage})`
            : undefined,
          backgroundSize: 'cover',
          paddingBottom: '32px',
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif',
          ...nodeStyleToCss(node),
        }}
      >
        {children}
      </div>
    );
  }

  let body: React.ReactNode = null;
  switch (node.type) {
    case 'Banner':
      body = <BannerMaterial nodeId={node.id} props={node.props} />;
      break;
    case 'Countdown':
      body = <CountdownMaterial props={node.props} />;
      break;
    case 'CouponCard':
      body = <CouponCardMaterial nodeId={node.id} props={node.props} />;
      break;
    case 'ProductGrid':
      body = <ProductGridMaterial nodeId={node.id} props={node.props} />;
      break;
  }

  return (
    <div
      data-node-id={node.id}
      data-node-type={node.type}
      onClick={(e) => {
        if (mode === 'canvas') {
          e.stopPropagation();
          onSelectNode?.(node.id);
        }
      }}
      style={{
        position: 'relative',
        cursor: mode === 'canvas' ? 'pointer' : undefined,
        ...nodeStyleToCss(node),
      }}
    >
      {body}
      {children}
    </div>
  );
}

export interface PageRendererProps extends Partial<CampaignRenderContextValue> {
  schema: PageData;
}

/**
 * 双端同构页面渲染器（同时运行在 Node SSR 直出、C 端水合与 B 端 iframe 沙箱画布中）
 */
export function PageRenderer({
  schema,
  serverNow = 0,
  mode = 'live',
  selectedNodeId = null,
  couponMap,
  onSelectNode,
  onClaimCoupon,
  onTrackClick,
}: PageRendererProps) {
  return (
    <CampaignRenderContext.Provider
      value={{
        serverNow,
        mode,
        selectedNodeId,
        couponMap,
        onSelectNode,
        onClaimCoupon,
        onTrackClick,
      }}
    >
      <NodeView schema={schema} nodeId={schema.rootId} />
    </CampaignRenderContext.Provider>
  );
}
