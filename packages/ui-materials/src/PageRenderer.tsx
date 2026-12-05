import {
  type ComponentNode,
  type NodeId,
  type PageData,
  type RuntimeResourceBag,
  materialRegistry,
} from '@flash/schema-protocol';
import React from 'react';
import { registerDesignRenderers } from './design/renderers.js';
import {
  CampaignRenderContext,
  type CampaignRenderContextValue,
  useCampaignRenderContext,
} from './context.js';
import { BannerMaterial } from './materials/BannerMaterial.js';
import { CountdownMaterial } from './materials/CountdownMaterial.js';
import { SectionContainerMaterial } from './materials/SectionContainerMaterial.js';
import { TabsContainerMaterial } from './materials/TabsContainerMaterial.js';

export interface MaterialRenderSlotContext {
  node: ComponentNode;
  effectiveProps: Record<string, unknown>;
  childElements: React.ReactNode[];
  isSubtreeSelected: boolean;
}

export type MaterialRendererFn = (slot: MaterialRenderSlotContext) => React.ReactNode;

/**
 * 微内核前端渲染组件注册表：与 `@flash/schema-protocol` 中的 `materialRegistry` 一一映射，消灭 switch-case 硬编码
 */
const rendererRegistry = new Map<string, MaterialRendererFn>();

export function registerMaterialRenderer(type: string, renderer: MaterialRendererFn): void {
  rendererRegistry.set(type, renderer);
}

export function getMaterialRenderer(type: string): MaterialRendererFn | undefined {
  return rendererRegistry.get(type);
}

export function getRegisteredMaterialRendererTypes(): string[] {
  return Array.from(rendererRegistry.keys());
}

registerDesignRenderers(registerMaterialRenderer);

// 注册内置与业务插件渲染器
registerMaterialRenderer('SectionContainer', ({ effectiveProps, childElements, node }) => (
  <SectionContainerMaterial
    props={effectiveProps as never}
    hasChildren={node.childrenIds.length > 0}
  >
    {childElements}
  </SectionContainerMaterial>
));

registerMaterialRenderer('TabsContainer', ({ node, effectiveProps, childElements }) => (
  <TabsContainerMaterial
    nodeId={node.id}
    props={effectiveProps as never}
    childSlots={childElements}
  />
));

registerMaterialRenderer('Banner', ({ node, effectiveProps }) => (
  <BannerMaterial nodeId={node.id} props={effectiveProps as never} />
));

registerMaterialRenderer('Countdown', ({ effectiveProps }) => (
  <CountdownMaterial props={effectiveProps as never} />
));

/**
 * 组件级错误边界隔离（Fault Isolation）：
 * 单个业务插件抛错时仅降级当前坑位，绝不导致整张大促活动页白屏崩溃。
 */
interface ErrorBoundaryProps {
  nodeId: NodeId;
  nodeType: string;
  mode: 'live' | 'canvas';
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class MaterialErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public override state: ErrorBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  public override render() {
    if (this.state.hasError) {
      if (this.props.mode === 'live') {
        return <div data-node-isolated-error={this.props.nodeId} style={{ display: 'none' }} />;
      }
      return (
        <div
          style={{
            margin: '8px 12px',
            padding: '10px 12px',
            borderRadius: '8px',
            backgroundColor: '#fef2f2',
            border: '1px solid #fecaca',
            color: '#b91c1c',
            fontSize: '12px',
          }}
        >
          {`组件渲染异常已隔离 (${this.props.nodeType} #${this.props.nodeId})`}
        </div>
      );
    }
    return this.props.children;
  }
}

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

function isTargetInSubtree(
  schema: PageData,
  rootNodeId: NodeId,
  targetId: NodeId | null | undefined,
): boolean {
  if (!targetId) return false;
  let cursor: NodeId | null = targetId;
  const visited = new Set<NodeId>();
  while (cursor !== null) {
    if (cursor === rootNodeId) return true;
    if (visited.has(cursor)) break;
    visited.add(cursor);
    cursor = schema.nodes[cursor]?.parentId ?? null;
  }
  return false;
}

/**
 * 当节点在画布中激活某个 previewVariant 时，将该 variant 声明的 mockResources（含 `__self__` 占位符）
 * 透明合并进局部渲染上下文，使业务物料无需编写任何预览判断代码即可切换多态视图！
 */
function buildVariantScopedResources(
  baseResources: RuntimeResourceBag,
  node: ComponentNode,
  mockResources: Record<string, Record<string, unknown>> | undefined,
  effectiveProps: Record<string, unknown>,
): RuntimeResourceBag {
  if (!mockResources) return baseResources;

  const refFields = materialRegistry.getResourceRefFields(node.type);
  const merged: RuntimeResourceBag = { ...baseResources };

  for (const [provider, mockBag] of Object.entries(mockResources)) {
    const nextProviderBag: Record<string, unknown> = { ...(merged[provider] ?? {}) };
    for (const [mockKey, mockVal] of Object.entries(mockBag)) {
      if (mockKey === '__self__') {
        const matchingField = refFields.find((f) => f.provider === provider && !f.multiple);
        const boundId = matchingField ? effectiveProps[matchingField.key] : undefined;
        if (typeof boundId === 'string' && boundId.length > 0) {
          nextProviderBag[boundId] = mockVal;
        }
      } else {
        nextProviderBag[mockKey] = mockVal;
      }
    }
    merged[provider] = nextProviderBag;
  }

  return merged;
}

interface NodeViewProps {
  schema: PageData;
  nodeId: NodeId;
}

function MaterialSlotRenderer({
  renderer,
  slot,
}: {
  renderer: MaterialRendererFn;
  slot: MaterialRenderSlotContext;
}) {
  return <>{renderer(slot)}</>;
}

function NodeView({ schema, nodeId }: NodeViewProps) {
  const ctx = useCampaignRenderContext();
  const { mode, selectedNodeId, nodeLabels, componentHighlights, previewVariants, onSelectNode } =
    ctx;
  const node = schema.nodes[nodeId];
  if (!node) return null;

  const childElements = node.childrenIds.map((childId) => (
    <NodeView key={childId} schema={schema} nodeId={childId} />
  ));

  if (node.type === 'PageRoot') {
    const rootProps = node.props as { backgroundColor?: string; backgroundImage?: string };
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
          backgroundColor: rootProps.backgroundColor || '#f8fafc',
          backgroundImage: rootProps.backgroundImage
            ? `url(${rootProps.backgroundImage})`
            : undefined,
          backgroundSize: 'cover',
          paddingBottom: '32px',
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif',
          ...nodeStyleToCss(node),
        }}
      >
        {childElements}
      </div>
    );
  }

  const renderer = getMaterialRenderer(node.type);
  if (!renderer) {
    if (mode === 'canvas' && node.type.startsWith('design.')) {
      return (
        <div
          data-node-id={node.id}
          data-node-type={node.type}
          data-remote-pending="true"
          style={{
            margin: '8px 12px',
            padding: '12px 14px',
            borderRadius: '8px',
            backgroundColor: '#eff6ff',
            border: '1px dashed #93c5fd',
            color: '#1d4ed8',
            fontSize: '12px',
          }}
        >
          {`远程组件加载中或未注册 (${node.type})`}
        </div>
      );
    }
    return null;
  }

  const activeVariantId = previewVariants?.[node.id];
  const manifest = materialRegistry.get(node.type);
  const matchedVariant = activeVariantId
    ? manifest?.previewVariants?.find((v) => v.id === activeVariantId)
    : undefined;

  const effectiveProps: Record<string, unknown> = matchedVariant?.mockProps
    ? { ...(node.props as Record<string, unknown>), ...matchedVariant.mockProps }
    : (node.props as Record<string, unknown>);

  const isSubtreeSelected =
    mode === 'canvas' ? isTargetInSubtree(schema, node.id, selectedNodeId) : false;

  const renderedBody = (
    <MaterialSlotRenderer
      renderer={renderer}
      slot={{
        node,
        effectiveProps,
        childElements,
        isSubtreeSelected,
      }}
    />
  );

  const wrappedContent = matchedVariant?.mockResources ? (
    <CampaignRenderContext.Provider
      value={{
        ...ctx,
        resources: buildVariantScopedResources(
          ctx.resources,
          node,
          matchedVariant.mockResources,
          effectiveProps,
        ),
      }}
    >
      {renderedBody}
    </CampaignRenderContext.Provider>
  ) : (
    renderedBody
  );

  const isSelected = mode === 'canvas' && selectedNodeId === node.id;
  const compHighlight = mode === 'canvas' ? componentHighlights?.[node.id] : undefined;
  const growVal = typeof effectiveProps.grow === 'number' && effectiveProps.grow > 0 ? effectiveProps.grow : undefined;
  const alignSelfVal =
    typeof effectiveProps.alignSelf === 'string'
      ? (effectiveProps.alignSelf as React.CSSProperties['alignSelf'])
      : undefined;
  const fixedSmallImage =
    node.type === 'DesignImage' &&
    typeof effectiveProps.width === 'number' &&
    effectiveProps.width <= 160;
  const fixedWidthStack =
    node.type === 'DesignStack' && typeof effectiveProps.width === 'number';
  const nowrapText = node.type === 'DesignText' && effectiveProps.nowrap === true;
  const flexItemStyle: React.CSSProperties = {
    minWidth: 0,
    ...(growVal !== undefined ? { flexGrow: growVal, flexBasis: 0 } : {}),
    ...(alignSelfVal ? { alignSelf: alignSelfVal } : {}),
    ...(fixedSmallImage || fixedWidthStack || nowrapText ? { flexShrink: 0 } : {}),
  };

  const highlightColor =
    compHighlight?.status === 'reuse_direct'
      ? '#059669'
      : compHighlight?.status === 'modify_existing'
        ? '#d97706'
        : compHighlight?.status === 'static_layout'
          ? '#64748b'
          : '#4f46e5';
  const selectionStyle: React.CSSProperties = isSelected
    ? {
        outline: `2px solid ${compHighlight ? highlightColor : '#2563eb'}`,
        outlineOffset: '-2px',
        zIndex: 20,
      }
    : compHighlight
      ? {
          outline: `1px dashed ${highlightColor}66`,
          outlineOffset: '-1px',
          zIndex: 5,
        }
      : {};
  const activeTagText = isSelected
    ? compHighlight?.title || nodeLabels?.[node.id] || manifest?.title || node.type
    : compHighlight?.badge;

  return (
    <MaterialErrorBoundary nodeId={node.id} nodeType={node.type} mode={mode}>
      <div
        data-node-id={node.id}
        data-node-type={node.type}
        data-canvas-selected={isSelected ? 'true' : undefined}
        data-canvas-component={compHighlight ? 'true' : undefined}
        onClick={(e) => {
          if (mode === 'canvas') {
            e.stopPropagation();
            onSelectNode?.(node.id);
          }
        }}
        style={{
          position: 'relative',
          cursor: mode === 'canvas' ? 'pointer' : undefined,
          ...flexItemStyle,
          ...nodeStyleToCss(node),
          ...selectionStyle,
        }}
      >
        {mode === 'canvas' && activeTagText && (isSelected || compHighlight?.badge) && (
          <span
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              zIndex: isSelected ? 30 : 10,
              pointerEvents: 'none',
              padding: '2px 7px',
              fontSize: '10px',
              lineHeight: '14px',
              fontWeight: 600,
              letterSpacing: '0.01em',
              color: '#ffffff',
              backgroundColor: isSelected ? (compHighlight ? highlightColor : '#2563eb') : highlightColor,
              borderRadius: '0 0 6px 0',
              whiteSpace: 'nowrap',
              maxWidth: '100%',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              boxShadow: isSelected ? '0 2px 6px rgba(15, 23, 42, 0.2)' : undefined,
            }}
          >
            {activeTagText}
          </span>
        )}
        {wrappedContent}
      </div>
    </MaterialErrorBoundary>
  );
}

export interface PageRendererProps extends Partial<CampaignRenderContextValue> {
  schema: PageData;
}

/**
 * 微内核双端同构页面渲染器（自动归一化通用 resources 字典，兼容旧版 productMap / couponMap 入参）
 */
export function PageRenderer({
  schema,
  serverNow = 0,
  mode = 'live',
  selectedNodeId = null,
  nodeLabels,
  componentHighlights,
  resources,
  previewVariants,
  onSelectNode,
  onTrackClick,
}: PageRendererProps) {
  return (
    <CampaignRenderContext.Provider
      value={{
        serverNow,
        mode,
        selectedNodeId,
        nodeLabels,
        componentHighlights,
        resources: resources ?? {},
        previewVariants,
        onSelectNode,
        onTrackClick,
      }}
    >
      <NodeView schema={schema} nodeId={schema.rootId} />
    </CampaignRenderContext.Provider>
  );
}
