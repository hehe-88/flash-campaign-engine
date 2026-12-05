import { z } from 'zod';
import { defineMaterial, type MaterialFieldSpec } from './material-registry.js';

const color = z.string().regex(/^#[a-f\d]{6}(?:[a-f\d]{2})?$/i);
const length = z.number().min(0).max(4000);
const imageSrc = z
  .string()
  .regex(/^(?:https?:\/\/|data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,)/i);
export const designStackProps = z.object({
  direction: z.enum(['row', 'column']).default('column'),
  gap: length.default(0),
  top: length.default(0),
  right: length.default(0),
  bottom: length.default(0),
  left: length.default(0),
  radius: length.default(0),
  fill: color.default('#ffffff00'),
  borderTopColor: color.optional(),
  justify: z
    .enum(['flex-start', 'center', 'flex-end', 'space-between', 'space-around'])
    .optional(),
  align: z.enum(['stretch', 'flex-start', 'center', 'flex-end']).optional(),
  alignSelf: z.enum(['stretch', 'flex-start', 'center', 'flex-end']).optional(),
  grow: z.number().min(0).max(10).optional(),
  width: length.optional(),
  minHeight: length.optional(),
  backgroundImage: imageSrc.optional(),
});
export const designTextProps = z.object({
  text: z.string(),
  size: z.number().positive().max(1000).default(16),
  weight: z.number().min(1).max(1000).default(400),
  color: color.default('#202124'),
  grow: z.number().min(0).max(10).optional(),
  nowrap: z.boolean().optional(),
});
export const designImageProps = z.object({
  src: imageSrc,
  alt: z.string(),
  ratio: z.number().positive(),
  width: length.optional(),
  height: length.optional(),
  radius: length.optional(),
  fit: z.enum(['contain', 'cover']).optional(),
});

export const designLayerSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  kind: z.enum(['stack', 'text', 'image', 'instance', 'unknown']),
  key: z.string().optional(),
  values: z.record(z.string()).optional(),
  text: designTextProps.optional(),
  stack: designStackProps.optional(),
  image: designImageProps.optional(),
  children: z.array(z.string()),
});
export type DesignLayer = z.infer<typeof designLayerSchema>;
export const designFrameSchema = z.object({
  previewUrl: z
    .string()
    .url()
    .regex(/^https?:\/\//i)
    .optional(),
  fileKey: z.string().min(1),
  root: z.string().min(1),
  layers: z.array(designLayerSchema).min(1).max(1500),
});
export type DesignFrame = z.infer<typeof designFrameSchema>;

export const recognizedPropTypeSchema = z.enum([
  'text',
  'image',
  'color',
  'number',
  'boolean',
  'list',
]);
export type RecognizedPropType = z.infer<typeof recognizedPropTypeSchema>;

export const recognizedPropSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  type: recognizedPropTypeSchema.default('text'),
  sample: z.string().default(''),
  helpText: z.string().optional(),
  required: z.boolean().optional(),
});
export type RecognizedProp = z.infer<typeof recognizedPropSchema>;

/**
 * Agent 1 组件复用与改造四态分类（兼容历史落盘值 'matched' -> 'reuse_direct'）
 */
export const recognizedComponentStatusSchema = z.preprocess(
  (v) => (v === 'matched' ? 'reuse_direct' : v),
  z.enum(['reuse_direct', 'modify_existing', 'new_component', 'static_layout']),
);
export type RecognizedComponentStatus = z.infer<typeof recognizedComponentStatusSchema>;

export const componentModificationKindSchema = z.enum([
  'add_prop',
  'update_style',
  'add_variant',
  'add_interaction',
]);
export type ComponentModificationKind = z.infer<typeof componentModificationKindSchema>;

/**
 * 已有组件增量改造的原子修改项（供评审勾选、Agent 2 精确改动、评测 grounded 校验）
 */
export const componentModificationItemSchema = z.object({
  id: z.string().min(1),
  kind: componentModificationKindSchema,
  targetProp: z.string().optional(),
  label: z.string().optional(),
  propType: recognizedPropTypeSchema.optional(),
  sample: z.string().optional(),
  description: z.string().min(1),
  breaking: z.boolean().default(false),
});
export type ComponentModificationItem = z.infer<typeof componentModificationItemSchema>;

export const recognizedComponentSchema = z.object({
  id: z.string().min(1),
  canvasNodeId: z.string().min(1),
  componentName: z.string().min(1),
  title: z.string().min(1),
  category: z.enum(['navigation', 'interactive', 'business', 'layout']),
  status: recognizedComponentStatusSchema,
  matchedMaterialType: z.string().optional(),
  reusableGroup: z.string().optional(),
  reason: z.string(),
  interaction: z.string().default(''),
  props: z.array(recognizedPropSchema).default([]),
  /** reuse_direct 时从设计稿提取的直接复用 Props 预填映射 */
  propBindings: z.record(z.unknown()).optional(),
  /** modify_existing 时的结构化修改清单 */
  modifications: z.array(componentModificationItemSchema).default([]),
});
export type RecognizedComponent = z.infer<typeof recognizedComponentSchema>;

export const agent1GuardrailReportSchema = z.object({
  rawCount: z.number().int().nonnegative(),
  keptCount: z.number().int().nonnegative(),
  droppedRootOrMissingCount: z.number().int().nonnegative(),
  droppedOverlapCount: z.number().int().nonnegative(),
  invalidCatalogFallbackCount: z.number().int().nonnegative(),
  droppedHallucinatedPropsCount: z.number().int().nonnegative(),
  droppedHallucinatedModsCount: z.number().int().nonnegative().optional(),
  matchedLibraryCount: z.number().int().nonnegative(),
  modifyExistingCount: z.number().int().nonnegative().optional(),
  reusableGroupCount: z.number().int().nonnegative(),
  newComponentCount: z.number().int().nonnegative(),
  staticLayoutCount: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative().optional(),
});
export type Agent1GuardrailReport = z.infer<typeof agent1GuardrailReportSchema>;

export const designAnalysisSchema = z.object({
  summary: z.string(),
  source: z.enum(['agent', 'heuristic']),
  components: z.array(recognizedComponentSchema),
  guardrails: agent1GuardrailReportSchema.optional(),
});
export type DesignAnalysis = z.infer<typeof designAnalysisSchema>;

/**
 * 开发确认工作单（DevWorkPlan）：Agent 1 实例识别结果与 Agent 2 单组件研发之间的冻结契约
 */
export const directReuseItemSchema = z.object({
  canvasNodeId: z.string().min(1),
  title: z.string().min(1),
  materialType: z.string().min(1),
  propBindings: z.record(z.unknown()).default({}),
});
export type DirectReuseItem = z.infer<typeof directReuseItemSchema>;

export const devWorkTaskSchema = z.object({
  taskId: z.string().min(1),
  action: z.enum(['modify_existing', 'create_new']),
  componentName: z.string().min(1),
  title: z.string().min(1),
  baseMaterialType: z.string().optional(),
  reusableGroup: z.string().optional(),
  targetCanvasNodeIds: z.array(z.string().min(1)).min(1),
  approvedModifications: z.array(componentModificationItemSchema).default([]),
  approvedProps: z.array(recognizedPropSchema).default([]),
  devNotes: z.string().default(''),
  selected: z.boolean().default(true),
});
export type DevWorkTask = z.infer<typeof devWorkTaskSchema>;

export const devWorkPlanSchema = z.object({
  pageSlug: z.string().optional(),
  directReuseItems: z.array(directReuseItemSchema).default([]),
  devTasks: z.array(devWorkTaskSchema).default([]),
});
export type DevWorkPlan = z.infer<typeof devWorkPlanSchema>;

/**
 * 将 Agent 1 按画布节点输出的 DesignAnalysis 聚合去重为面向研发的 DevWorkPlan
 */
export function buildDevWorkPlanFromAnalysis(
  analysis: DesignAnalysis,
  pageSlug?: string,
): DevWorkPlan {
  const directReuseItems: DirectReuseItem[] = [];
  const taskMap = new Map<string, DevWorkTask>();

  for (const comp of analysis.components) {
    if (comp.status === 'static_layout') continue;

    if (comp.status === 'reuse_direct' && comp.matchedMaterialType) {
      const fallbackBindings = Object.fromEntries(
        comp.props.filter((p) => p.sample !== '').map((p) => [p.key, p.sample]),
      );
      directReuseItems.push({
        canvasNodeId: comp.canvasNodeId,
        title: comp.title,
        materialType: comp.matchedMaterialType,
        propBindings: comp.propBindings ?? fallbackBindings,
      });
      continue;
    }

    const action: DevWorkTask['action'] =
      comp.status === 'modify_existing' && comp.matchedMaterialType
        ? 'modify_existing'
        : 'create_new';
    const groupKey =
      action === 'modify_existing'
        ? `modify:${comp.matchedMaterialType}:${comp.reusableGroup || comp.componentName}`
        : `new:${comp.reusableGroup || comp.componentName}`;

    const existing = taskMap.get(groupKey);
    if (existing) {
      if (!existing.targetCanvasNodeIds.includes(comp.canvasNodeId)) {
        existing.targetCanvasNodeIds.push(comp.canvasNodeId);
      }
      for (const mod of comp.modifications) {
        if (!existing.approvedModifications.some((m) => m.id === mod.id)) {
          existing.approvedModifications.push(mod);
        }
      }
      continue;
    }

    taskMap.set(groupKey, {
      taskId: groupKey,
      action,
      componentName: comp.componentName,
      title: comp.title,
      ...(action === 'modify_existing' ? { baseMaterialType: comp.matchedMaterialType } : {}),
      ...(comp.reusableGroup ? { reusableGroup: comp.reusableGroup } : {}),
      targetCanvasNodeIds: [comp.canvasNodeId],
      approvedModifications: [...comp.modifications],
      approvedProps: [...comp.props],
      devNotes: comp.interaction || comp.reason,
      selected: true,
    });
  }

  return devWorkPlanSchema.parse({
    ...(pageSlug ? { pageSlug } : {}),
    directReuseItems,
    devTasks: [...taskMap.values()],
  });
}

export const codingAttemptTraceSchema = z.object({
  attempt: z.number().int().positive(),
  stage: z.enum(['ast_check', 'typecheck', 'passed']),
  passed: z.boolean(),
  durationMs: z.number().nonnegative(),
  error: z.string().optional(),
});
export type CodingAttemptTrace = z.infer<typeof codingAttemptTraceSchema>;

export const codingVerificationReportSchema = z.object({
  astCheckPassed: z.boolean(),
  typecheckPassed: z.boolean(),
  ssrDualModePassed: z.boolean(),
  propSensitivity: z.object({
    boundCount: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    rate: z.number().min(0).max(100),
    unbound: z.array(z.string()),
  }),
  interactionSmoke: z.object({
    passed: z.boolean(),
    detail: z.string(),
  }),
});
export type CodingVerificationReport = z.infer<typeof codingVerificationReportSchema>;

export const codingGenerationResultSchema = z.object({
  key: z.string().min(1),
  draftType: z.string().min(1),
  draftPath: z.string().min(1),
  mode: z.enum(['model', 'template']),
  model: z.string(),
  attempts: z.number().int().positive(),
  totalMs: z.number().nonnegative(),
  contract: z.lazy(() => designContractSchema),
  traces: z.array(codingAttemptTraceSchema),
  verification: codingVerificationReportSchema,
  sourceCode: z.string(),
  versionId: z.string().optional(),
  draftTag: z.string().optional(),
  bundleUrl: z.string().optional(),
  bundleIntegrity: z.string().optional(),
});
export type CodingGenerationResult = z.infer<typeof codingGenerationResultSchema>;
export const componentTaskSchema = z.object({
  fileKey: z.string().min(1),
  nodeId: z.string().min(1),
  matchKey: z.string().min(1),
  name: z.string().min(1),
  componentName: z
    .string()
    .regex(/^[A-Z][A-Za-z0-9]{0,63}$/)
    .optional(),
  reusableGroup: z.string().optional(),
  action: z.enum(['create_new', 'modify_existing']).optional(),
  baseMaterialType: z.string().optional(),
  modifications: z.array(componentModificationItemSchema).optional(),
  texts: z.array(z.string()).max(1500),
  properties: z.record(z.string()),
  requirement: z.string(),
  suggestedProps: z.array(recognizedPropSchema).optional(),
  layers: z.array(designLayerSchema).max(1500),
});
export type ComponentTask = z.infer<typeof componentTaskSchema>;
export const designFieldTypeSchema = z.enum(['text', 'image', 'number', 'boolean', 'list']);
export type DesignFieldType = z.infer<typeof designFieldTypeSchema>;
export const designFieldValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);
export type DesignFieldValue = z.infer<typeof designFieldValueSchema>;

export const designContractSchema = z
  .object({
    key: z.string().regex(/^[A-Z][A-Za-z0-9]{0,63}$/),
    version: z.number().int().positive().safe(),
    title: z.string().min(1),
    purpose: z.string().min(1),
    matchKey: z.string().min(1),
    fields: z
      .array(
        z.object({
          key: z
            .string()
            .regex(/^[a-z][A-Za-z0-9]*$/)
            .refine((k) => !['constructor', 'prototype', 'toString'].includes(k)),
          label: z.string().min(1),
          type: designFieldTypeSchema.optional(),
          sample: designFieldValueSchema,
          helpText: z.string().optional(),
          required: z.boolean().optional(),
          property: z.string().optional(),
          textIndex: z.number().int().nonnegative().optional(),
        }),
      )
      .min(1)
      .max(100),
  })
  .superRefine((value, ctx) => {
    if (new Set(value.fields.map((f) => f.key)).size !== value.fields.length)
      ctx.addIssue({ code: 'custom', message: '组件字段名重复' });
  });
export type DesignContract = z.infer<typeof designContractSchema>;
export function designType(c: DesignContract) {
  return `design.${c.key}@${c.version}`;
}
export function designDraftType(c: DesignContract) {
  return `design.${c.key}@dev`;
}

function coerceFieldValue(
  fieldType: DesignFieldType,
  raw: unknown,
  fallback: DesignFieldValue,
): DesignFieldValue {
  switch (fieldType) {
    case 'number': {
      if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
      if (typeof raw === 'string') {
        const m = /-?\d+(?:\.\d+)?/.exec(raw.replace(/,/g, ''));
        if (m) return Number(m[0]);
      }
      return typeof fallback === 'number' ? fallback : 0;
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return raw;
      if (typeof raw === 'string') {
        const low = raw.trim().toLowerCase();
        if (low === 'true' || low === '1' || low === 'yes') return true;
        if (low === 'false' || low === '0' || low === 'no') return false;
      }
      return typeof fallback === 'boolean' ? fallback : false;
    }
    case 'list': {
      if (Array.isArray(raw)) return raw.map((item) => String(item));
      if (typeof raw === 'string') {
        const parts = raw
          .split(/[\n,，、/|]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (parts.length) return parts;
      }
      return Array.isArray(fallback) ? fallback : [String(fallback)];
    }
    case 'image':
    case 'text':
    default:
      if (typeof raw === 'string') return raw;
      if (raw !== undefined && raw !== null) return String(raw);
      return typeof fallback === 'string' ? fallback : String(fallback);
  }
}

export function bindDesignFields(c: DesignContract, task: ComponentTask) {
  const firstImageUrl = task.layers.find((l) => l.image?.src || l.stack?.backgroundImage);
  const taskImageSrc = firstImageUrl?.image?.src || firstImageUrl?.stack?.backgroundImage;
  return Object.fromEntries(
    c.fields.map((f) => {
      const fieldType = f.type ?? 'text';
      const rawCandidate =
        (f.property === undefined ? undefined : task.properties[f.property]) ??
        (f.textIndex === undefined ? undefined : task.texts[f.textIndex]) ??
        (fieldType === 'image' && taskImageSrc ? taskImageSrc : undefined) ??
        (fieldType === 'list' && task.texts.length > 1 ? task.texts : undefined) ??
        f.sample;
      return [f.key, coerceFieldValue(fieldType, rawCandidate, f.sample)];
    }),
  );
}

function primitive(
  type: string,
  title: string,
  propsSchema: z.ZodTypeAny,
  sample: Record<string, unknown>,
  fields: MaterialFieldSpec[],
  isContainer = false,
) {
  defineMaterial({
    type,
    title,
    category: isContainer ? 'container' : 'interactive',
    layer: 'flow',
    isContainer,
    aiHint: title,
    propsSchema,
    defaultProps: () => sample,
    fields,
  });
}

primitive(
  'DesignStack',
  '布局容器',
  designStackProps,
  designStackProps.parse({}),
  [
    {
      key: 'direction',
      label: '排列方向',
      kind: 'segmented',
      options: [
        { label: '纵向', value: 'column' },
        { label: '横向', value: 'row' },
      ],
    },
    ...['gap', 'top', 'right', 'bottom', 'left', 'radius'].map((key, i) => ({
      key,
      label: ['间距', '上内边距', '右内边距', '下内边距', '左内边距', '圆角'][i]!,
      kind: 'number' as const,
      min: 0,
      max: 4000,
    })),
    { key: 'fill', label: '背景色', kind: 'color' },
  ],
  true,
);
primitive('DesignText', '文本', designTextProps, designTextProps.parse({ text: '文本' }), [
  { key: 'text', label: '文案', kind: 'text' },
  { key: 'size', label: '字号', kind: 'number', min: 1, max: 1000 },
  { key: 'weight', label: '字重', kind: 'number', min: 1, max: 1000 },
  { key: 'color', label: '文字颜色', kind: 'color' },
]);
primitive(
  'DesignImage',
  '设计图片',
  designImageProps,
  { src: 'https://example.com/image.png', alt: '', ratio: 1 },
  [
    { key: 'src', label: '图片地址', kind: 'text' },
    { key: 'alt', label: '替代文字', kind: 'text' },
    { key: 'ratio', label: '宽高比', kind: 'number', min: 0.01 },
  ],
);
primitive(
  'DesignGap',
  '待开发区域',
  z.object({ task: componentTaskSchema }),
  {
    task: {
      fileKey: 'example',
      nodeId: '1:1',
      matchKey: 'example:1:1',
      name: '待开发区域',
      texts: [],
      properties: {},
      requirement: '',
      layers: [],
    },
  },
  [],
);
