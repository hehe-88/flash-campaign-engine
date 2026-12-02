import { z } from 'zod';

/**
 * 节点唯一标识（非空字符串）
 */
export const NodeIdSchema = z.string().min(1, 'nodeId 不能为空');
export type NodeId = z.infer<typeof NodeIdSchema>;

/**
 * 跨端通用容器外观样式（双端同构渲染通用）
 */
export const NodeStyleSchema = z.object({
  paddingTop: z.number().int().nonnegative().optional(),
  paddingBottom: z.number().int().nonnegative().optional(),
  marginTop: z.number().int().nonnegative().optional(),
  marginBottom: z.number().int().nonnegative().optional(),
  borderRadius: z.number().int().nonnegative().optional(),
  backgroundColor: z.string().optional(),
});
export type NodeStyle = z.infer<typeof NodeStyleSchema>;

/**
 * 双向索引扁平树节点的公共基础字段：
 * - parentId: 指向父节点（仅 PageRoot 为 null）
 * - childrenIds: 有序子节点 ID 数组，表达同级兄弟渲染顺序
 */
export const baseNodeFields = {
  id: NodeIdSchema,
  parentId: NodeIdSchema.nullable(),
  childrenIds: z.array(NodeIdSchema),
  style: NodeStyleSchema.optional(),
};

// ============================================================================
// 已内置参考样板：1. PageRoot（页面根容器） & 2. Banner（防 CLS 头图物料）
// ============================================================================

export const PageRootPropsSchema = z.object({
  title: z.string().min(1, '活动标题不能为空'),
  backgroundColor: z.string().default('#f5f5f5'),
  backgroundImage: z.string().url().optional(),
});

export const PageRootNodeSchema = z.object({
  ...baseNodeFields,
  type: z.literal('PageRoot'),
  props: PageRootPropsSchema,
});

export const BannerPropsSchema = z.object({
  imageUrl: z.string().url('头图必须是合法 URL'),
  linkUrl: z.string().url().optional(),
  /**
   * 架构细节（C端防抖动）：强制要求正数宽高比（如 375/180 = 2.083），
   * 以便 SSR 首屏在图片未下载完成前提前用 CSS aspect-ratio 撑开占位高度，消除 CLS！
   */
  aspectRatio: z.number().positive('aspectRatio 必须大于 0 以防止首屏 CLS 布局偏移'),
});

export const BannerNodeSchema = z.object({
  ...baseNodeFields,
  type: z.literal('Banner'),
  props: BannerPropsSchema,
});

// ============================================================================
// ✍️ TODO (Task 1.1)：请亲手完成以下 3 个核心营销物料 Schema，并注册进判别联合
// ============================================================================
//
// 1. Countdown（高精度零漂移倒计时组件）
//    - type: z.literal('Countdown')
//    - props (CountdownPropsSchema):
//      - targetTime: 正整数毫秒时间戳 (z.number().int().positive())
//      - prefixText: 字符串，默认值为 '距活动结束还剩'
//      - themeColor: 可选字符串
//
export const CountdownPropsSchema = z.object({
  targetTime: z.number().int().positive(),
  prefixText: z.string().default('距活动结束还剩'),
  themeColor: z.string().optional()
})

export const CountdownNodeSchema = z.object({
  ...baseNodeFields,
  type: z.literal('Countdown'),
  props: CountdownPropsSchema
})

// 2. CouponCard（高并发秒杀领券组件）
//    - type: z.literal('CouponCard')
//    - props (CouponCardPropsSchema):
//      - couponId: 非空字符串（关联后端 coupons 表主键）
//      - title: 非空字符串
//      - discountCents: 正整数，单位【分】（严禁浮点数，避免 JS 0.1+0.2 精度事故）
//      - thresholdCents: 非负整数，单位【分】（0 代表无门槛券）
//      - buttonText: 字符串，默认值为 '立即疯抢'
//      - 业务防呆校验 (.refine)：当 thresholdCents > 0 时，必须满足 discountCents <= thresholdCents！
//    💡 Tech Lead 避坑提示：
//       Zod v3 的 z.discriminatedUnion('type', [...]) 要求数组内每一项必须是纯粹的 ZodObject。
//       因此请把 .refine(...) 挂在内部的 `CouponCardPropsSchema` 上，而不要挂在外层 `CouponCardNodeSchema` 上！
//

export const CouponCardPropsSchema = z.object({
  couponId: z.string().min(1),
  title: z.string().min(1),
  // 优惠面额
  discountCents: z.number().positive().int(),
  // 使用门槛
  thresholdCents: z.number().int().nonnegative(),
  buttonText: z.string().default('立即疯抢'),
}).refine((args) => {
  return args.thresholdCents === 0 || args.discountCents <= args.thresholdCents
})

export const CouponCardNodeSchema = z.object({
  ...baseNodeFields,
  type: z.literal('CouponCard'),
  props: CouponCardPropsSchema
})
// 3. ProductGrid（商品宫格组件）
//    - type: z.literal('ProductGrid')
//    - props (ProductGridPropsSchema):
//      - columns: 仅允许字面量 1 | 2 | 3，默认值为 2
//      - items: 至少包含 1 个商品的数组 (.min(1))，每个商品项 (ProductItemSchema) 包含：
//        - id: 非空字符串
//        - name: 非空字符串
//        - imageUrl: 合法 URL 字符串
//        - priceCents: 正整数（到手价，分）
//        - originalPriceCents: 可选正整数（划线原价，分）
export const ProductItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  imageUrl: z.string().url(),
  priceCents: z.number().int().positive(),
  originalPriceCents: z.number().int().positive().optional(),
})

export const ProductGridPropsSchema = z.object({
  columns: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(2),
  items: z.array(ProductItemSchema).min(1)
})

export const ProductGridNodeSchema = z.object({
  ...baseNodeFields,
  type: z.literal('ProductGrid'),
  props: ProductGridPropsSchema
})
/**
 * 跨端组件节点判别联合（Discriminated Union）
 * 编译期可自动收窄 node.props 类型，运行期按 node.type 做 O(1) 哈希分发校验。
 *
 * ✍️ TODO (Task 1.1)：把你实现的 CountdownNodeSchema、CouponCardNodeSchema、ProductGridNodeSchema 加入下方联合数组！
 */
export const ComponentNodeSchema = z.discriminatedUnion('type', [
  PageRootNodeSchema,
  BannerNodeSchema,
  CountdownNodeSchema,
  CouponCardNodeSchema,
  ProductGridNodeSchema
]);

export type ComponentNode = z.infer<typeof ComponentNodeSchema>;
export type ComponentType = ComponentNode['type'];
