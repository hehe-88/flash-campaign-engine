import { z } from 'zod';
import { defineMaterial, materialRegistry } from './material-registry.js';

export const NodeIdSchema = z.string().min(1, 'nodeId 不能为空');
export type NodeId = z.infer<typeof NodeIdSchema>;

export const NodeOriginSchema = z.enum(['manual', 'ai', 'ai-edited']);
export type NodeOrigin = z.infer<typeof NodeOriginSchema>;

export const NodeStyleSchema = z.object({
  paddingTop: z.number().int().nonnegative().optional(),
  paddingBottom: z.number().int().nonnegative().optional(),
  marginTop: z.number().int().nonnegative().optional(),
  marginBottom: z.number().int().nonnegative().optional(),
  borderRadius: z.number().int().nonnegative().optional(),
  backgroundColor: z.string().optional(),
});
export type NodeStyle = z.infer<typeof NodeStyleSchema>;

export const baseNodeFields = {
  id: NodeIdSchema,
  parentId: NodeIdSchema.nullable(),
  childrenIds: z.array(NodeIdSchema),
  style: NodeStyleSchema.optional(),
  origin: NodeOriginSchema.optional(),
};

// ============================================================================
// 内核页面根容器与内置标准可复用组件库（作为 Agent 1 复用识别基准库）
// ============================================================================
export const PageRootPropsSchema = z.object({
  title: z.string().min(1, '页面标题不能为空'),
  backgroundColor: z.string().default('#f8fafc'),
  backgroundImage: z.string().url().optional(),
});

export const PageRootManifest = defineMaterial({
  type: 'PageRoot',
  title: '页面根容器',
  category: 'container',
  layer: 'flow',
  isContainer: true,
  aiHint: '页面唯一顶层根容器，不可重复新增或删除',
  propsSchema: PageRootPropsSchema,
  defaultProps: () => ({
    title: '未命名设计页',
    backgroundColor: '#f8fafc',
  }),
  fields: [
    { key: 'title', label: '页面标题', kind: 'text', aiDescription: '页面顶栏标题' },
    {
      key: 'backgroundColor',
      label: '页面底色',
      kind: 'color',
      presets: ['#ffffff', '#f8fafc', '#fff5f5', '#0f172a'],
      aiDescription: '页面整体背景色 HEX',
    },
  ],
});

export const SectionContainerPropsSchema = z.object({
  title: z.string().min(1, '区块标题不能为空'),
  subtitle: z.string().optional(),
  badgeText: z.string().optional(),
  themeColor: z.string().default('#2563eb'),
});

export const SectionContainerManifest = defineMaterial({
  type: 'SectionContainer',
  title: '区块容器',
  category: 'container',
  layer: 'flow',
  isContainer: true,
  aiHint: '标准主题区块卡片容器，带主标题、副标题与角标，用于承载同一主题下的子组件',
  propsSchema: SectionContainerPropsSchema,
  defaultProps: () => ({
    title: '精选内容区块',
    subtitle: '标准容器组件',
    badgeText: 'FEATURED',
    themeColor: '#2563eb',
  }),
  fields: [
    { key: 'title', label: '区块主标题', kind: 'text', aiDescription: '区块主标题' },
    {
      key: 'subtitle',
      label: '副标题',
      kind: 'text',
      optional: true,
      aiDescription: '区块补充说明文案',
    },
    {
      key: 'badgeText',
      label: '角标文案',
      kind: 'text',
      optional: true,
      aiDescription: '2~6字短角标',
    },
    {
      key: 'themeColor',
      label: '主题色',
      kind: 'color',
      presets: ['#2563eb', '#e02e24', '#7c3aed', '#0f172a'],
      optional: true,
      aiDescription: '主题强调色 HEX',
    },
  ],
});

export const TabItemSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1, 'Tab 标签名不能为空'),
});

export const TabsContainerPropsSchema = z.object({
  tabs: z.array(TabItemSchema).min(1, '至少配置 1 个 Tab 分组'),
  defaultActiveIndex: z.number().int().nonnegative().default(0),
  activeColor: z.string().default('#2563eb'),
});

export const TabsContainerManifest = defineMaterial({
  type: 'TabsContainer',
  title: 'Tab 切换容器',
  category: 'container',
  layer: 'flow',
  isContainer: true,
  aiHint:
    '多分类或多时段标签页切换容器；tabs 数组第 i 项对应 childrenIds 下的第 i 个子面板',
  propsSchema: TabsContainerPropsSchema,
  defaultProps: () => ({
    tabs: [
      { id: 'tab_1', label: '精选分类 A' },
      { id: 'tab_2', label: '精选分类 B' },
    ],
    defaultActiveIndex: 0,
    activeColor: '#2563eb',
  }),
  fields: [
    {
      key: 'tabs',
      label: 'Tab 分栏列表',
      kind: 'tabs-list',
      aiDescription: 'Tab 数组，格式为 [{id, label}]',
    },
    {
      key: 'activeColor',
      label: '激活态高亮色',
      kind: 'color',
      presets: ['#2563eb', '#e02e24', '#7c3aed', '#16a34a'],
      optional: true,
    },
  ],
});

export const BannerPropsSchema = z.object({
  imageUrl: z.string().url('头图必须是合法 URL'),
  linkUrl: z.string().url().optional(),
  aspectRatio: z.number().positive('aspectRatio 必须大于 0 以防止布局偏移'),
});

export const BannerManifest = defineMaterial({
  type: 'Banner',
  title: '主视觉头图',
  category: 'marketing',
  layer: 'flow',
  isContainer: false,
  aiHint: '顶部或楼层主视觉大图/宣传横幅组件，支持配置图片 URL、跳转链接和宽高比',
  propsSchema: BannerPropsSchema,
  defaultProps: () => ({
    imageUrl:
      'https://images.unsplash.com/photo-1607082348824-0a96f2a4b9da?auto=format&fit=crop&w=1000&q=80',
    aspectRatio: 2.15,
  }),
  fields: [
    { key: 'imageUrl', label: '图片地址', kind: 'text', aiDescription: '合法 HTTPS 图片 URL' },
    {
      key: 'aspectRatio',
      label: '预设宽高比',
      kind: 'number',
      min: 0.5,
      max: 6,
      step: 0.05,
      aiDescription: '宽除以高的正数比值，常规横幅推荐 2.15',
    },
  ],
});

export const CountdownPropsSchema = z.object({
  targetTime: z.number().int().positive(),
  prefixText: z.string().default('距活动结束还剩'),
  themeColor: z.string().optional(),
});

export const CountdownManifest = defineMaterial({
  type: 'Countdown',
  title: '对时倒计时',
  category: 'interactive',
  layer: 'flow',
  isContainer: false,
  aiHint: '实时倒计时条组件，适用于限时秒杀、活动收官、开售倒计时场景',
  propsSchema: CountdownPropsSchema,
  defaultProps: () => ({
    targetTime: Date.now() + 6 * 3600_000,
    prefixText: '距本场活动结束仅剩',
    themeColor: '#e02e24',
  }),
  fields: [
    { key: 'prefixText', label: '倒计时前缀文案', kind: 'text' },
    {
      key: 'targetTime',
      label: '目标截止时间',
      kind: 'timestamp',
      presetHours: [2, 6, 12, 24],
      aiDescription: '未来截止时刻的毫秒级 Unix 时间戳',
    },
  ],
  previewVariants: [
    {
      id: 'active_countdown',
      label: '进行中 (剩2小时)',
      mockProps: {
        targetTime: 1_700_000_000_000 + 2 * 3600_000,
        prefixText: '距活动结束还剩',
      },
    },
    {
      id: 'ended_countdown',
      label: '已截止归零态',
      mockProps: {
        targetTime: 1_700_000_000_000 - 1000,
        prefixText: '活动已收官',
      },
    },
  ],
});

export type PageRootProps = z.infer<typeof PageRootPropsSchema>;
export type SectionContainerProps = z.infer<typeof SectionContainerPropsSchema>;
export type TabsContainerProps = z.infer<typeof TabsContainerPropsSchema>;
export type BannerProps = z.infer<typeof BannerPropsSchema>;
export type CountdownProps = z.infer<typeof CountdownPropsSchema>;

/**
 * 开放式微内核节点运行时校验器：
 * 通过 `defineMaterial(...)` 动态注册的组件与 Agent 2 生成的 `design.<Key>@dev / @<v>` 组件均自动纳入校验。
 */
const BaseOpenNodeSchema = z.object({
  ...baseNodeFields,
  type: z.string().min(1, '组件 type 不能为空'),
  props: z.record(z.string(), z.unknown()),
});

export interface OpenComponentNode<
  TType extends string = string,
  TProps extends Record<string, unknown> = Record<string, unknown>,
> {
  id: NodeId;
  type: TType;
  parentId: NodeId | null;
  childrenIds: NodeId[];
  style?: NodeStyle;
  origin?: NodeOrigin;
  props: TProps;
}

export type BuiltinComponentNode =
  | OpenComponentNode<'PageRoot', PageRootProps>
  | OpenComponentNode<'SectionContainer', SectionContainerProps>
  | OpenComponentNode<'TabsContainer', TabsContainerProps>
  | OpenComponentNode<'Banner', BannerProps>
  | OpenComponentNode<'Countdown', CountdownProps>;

export type ComponentNode = BuiltinComponentNode | OpenComponentNode<string, Record<string, unknown>>;
export type ComponentType = string;

const DEV_DESIGN_DRAFT_TYPE = /^design\.[A-Z][A-Za-z0-9]{0,63}@dev$/;

export const ComponentNodeSchema: z.ZodType<ComponentNode, z.ZodTypeDef, unknown> =
  BaseOpenNodeSchema.transform((node, ctx) => {
    const manifest = materialRegistry.get(node.type);
    if (!manifest) {
      if (DEV_DESIGN_DRAFT_TYPE.test(node.type)) {
        return node as ComponentNode;
      }
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['type'],
        fatal: true,
        message: `未注册的物料组件类型 "${node.type}"`,
      });
      return z.NEVER;
    }

    const parsedProps = manifest.propsSchema.safeParse(node.props);
    if (!parsedProps.success) {
      for (const issue of parsedProps.error.issues) {
        ctx.addIssue({
          ...issue,
          fatal: true,
          path: ['props', ...issue.path],
        });
      }
      return z.NEVER;
    }

    return {
      ...node,
      props: parsedProps.data as Record<string, unknown>,
    } as ComponentNode;
  });

export function isContainerNodeType(type: string): boolean {
  return materialRegistry.isContainer(type);
}

export function isOverlayNodeType(type: string): boolean {
  return materialRegistry.isOverlay(type);
}

export type RuntimeResourceBag = Record<string, Record<string, unknown>>;
