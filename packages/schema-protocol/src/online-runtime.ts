import { z } from 'zod';
import {
  codingAttemptTraceSchema,
  codingVerificationReportSchema,
  designContractSchema,
} from './design.js';
import { baseNodeFields } from './materials.js';
import type { RawPageData } from './page-schema.js';

/**
 * 跨进程/跨 iframe 传输层页面节点 Schema：
 * 允许携带尚未在当前进程动态注册的远程 design.* 物料，待 RemoteMaterialLoader 加载完成后再走严格 PageSchema 校验。
 */
export const WireComponentNodeSchema = z.object({
  ...baseNodeFields,
  type: z.string().min(1),
  props: z.record(z.unknown()).default({}),
});
export type WireComponentNode = z.infer<typeof WireComponentNodeSchema>;

export const WirePageSchema = z.object({
  version: z.literal(1).default(1),
  rootId: z.string().min(1),
  nodes: z.record(z.string().min(1), WireComponentNodeSchema),
});
export type WirePageData = z.infer<typeof WirePageSchema>;

/**
 * 线上 RBAC 角色定义
 * - ops: 运营/设计（Figma 导入、草稿生成、画布搭建、页面发布）
 * - developer: 前端研发（含正式物料发布、Git PR 沉淀、平台评测）
 * - admin: 平台管理员（全部权限）
 */
export const AuthRoleSchema = z.enum(['ops', 'developer', 'admin']);
export type AuthRole = z.infer<typeof AuthRoleSchema>;

export const MaterialVersionStatusSchema = z.enum(['draft', 'published', 'archived']);
export type MaterialVersionStatus = z.infer<typeof MaterialVersionStatusSchema>;

/**
 * 远程物料元数据契约（供前端 RemoteMaterialLoader 按需拉取 ESM Bundle）
 */
export const RemoteMaterialMetaSchema = z.object({
  id: z.string().min(1).optional(),
  type: z.string().min(1),
  componentKey: z.string().regex(/^[A-Z][A-Za-z0-9]{0,63}$/),
  version: z.number().int().positive().nullable().optional(),
  draftTag: z.string().min(1).nullable().optional(),
  status: MaterialVersionStatusSchema,
  manifest: designContractSchema,
  bundleUrl: z.string().min(1),
  bundleIntegrity: z.string().regex(/^sha256-[A-Za-z0-9+/=]+$/),
  createdBy: z.string().optional(),
  publishedAt: z.string().nullable().optional(),
});
export type RemoteMaterialMeta = z.infer<typeof RemoteMaterialMetaSchema>;

/**
 * 页面发布快照中锁定的单个远程物料版本条目
 */
export const MaterialLockEntrySchema = z.object({
  bundleUrl: z.string().min(1),
  integrity: z.string().regex(/^sha256-[A-Za-z0-9+/=]+$/),
  version: z.number().int().positive(),
  manifest: designContractSchema.optional(),
});
export type MaterialLockEntry = z.infer<typeof MaterialLockEntrySchema>;

/**
 * 不可变页面发布快照（PageRelease）
 */
export const PageReleaseSnapshotSchema = z.object({
  id: z.string().min(1),
  pageId: z.string().min(1),
  slug: z.string().min(1),
  releaseNo: z.number().int().positive(),
  schemaSnapshot: WirePageSchema,
  materialsLock: z.record(z.string(), MaterialLockEntrySchema),
  publishedBy: z.string().min(1),
  publishedAt: z.string().min(1),
});
export type PageReleaseSnapshot = z.infer<typeof PageReleaseSnapshotSchema>;

/**
 * 异步 Coding Agent 任务状态机与 SSE 进度事件契约
 */
export const CodingJobTypeSchema = z.enum(['generate_draft', 'publish_material', 'git_pr']);
export type CodingJobType = z.infer<typeof CodingJobTypeSchema>;

export const CodingJobStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed']);
export type CodingJobStatus = z.infer<typeof CodingJobStatusSchema>;

export const CodingJobStageSchema = z.enum([
  'queued',
  'generating',
  'ast_check',
  'typecheck',
  'verifying',
  'bundling',
  'uploading',
  'ready',
  'failed',
]);
export type CodingJobStage = z.infer<typeof CodingJobStageSchema>;

export const CodingJobProgressEventSchema = z.object({
  jobId: z.string().min(1),
  status: CodingJobStatusSchema,
  stage: CodingJobStageSchema,
  attempt: z.number().int().nonnegative().optional(),
  message: z.string(),
  diagnostic: z.string().optional(),
  timestamp: z.string(),
  resultVersionId: z.string().optional(),
  materialType: z.string().optional(),
  bundleUrl: z.string().optional(),
});
export type CodingJobProgressEvent = z.infer<typeof CodingJobProgressEventSchema>;

export const CodingJobRecordSchema = z.object({
  id: z.string().min(1),
  jobType: CodingJobTypeSchema,
  status: CodingJobStatusSchema,
  stage: CodingJobStageSchema,
  componentKey: z.string().min(1),
  payload: z.record(z.unknown()),
  resultVersionId: z.string().nullable().optional(),
  result: z.record(z.unknown()).nullable().optional(),
  traces: z.array(codingAttemptTraceSchema).default([]),
  verification: codingVerificationReportSchema.nullable().optional(),
  modelName: z.string().nullable().optional(),
  attempts: z.number().int().nonnegative().default(0),
  totalMs: z.number().nonnegative().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  createdBy: z.string().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CodingJobRecord = z.infer<typeof CodingJobRecordSchema>;

/**
 * Studio <-> 独立子域名 Preview Sandbox 的双向 postMessage 协议
 */
export const PreviewSandboxMessageSchema = z.discriminatedUnion('kind', [
  z.object({
    protocol: z.literal('flash-preview/v1'),
    kind: z.literal('PREVIEW_READY'),
  }),
  z.object({
    protocol: z.literal('flash-preview/v1'),
    kind: z.literal('SYNC_PAGE_STATE'),
    pageSchema: WirePageSchema,
    mode: z.enum(['canvas', 'live']),
    selectedNodeId: z.string().nullable().optional(),
    remoteMaterials: z.record(z.string(), RemoteMaterialMetaSchema).default({}),
  }),
  z.object({
    protocol: z.literal('flash-preview/v1'),
    kind: z.literal('NODE_SELECTED'),
    nodeId: z.string().nullable(),
  }),
  z.object({
    protocol: z.literal('flash-preview/v1'),
    kind: z.literal('MATERIAL_LOAD_ERROR'),
    materialType: z.string().min(1),
    message: z.string().min(1),
  }),
]);
export type PreviewSandboxMessage = z.infer<typeof PreviewSandboxMessageSchema>;

/**
 * 生成带唯一草稿标识的远程草稿组件类型名，如 design.SearchFilterBar@draft-8f3a1c
 */
export function designTaggedDraftType(key: string, draftTag: string): string {
  return `design.${key}@${draftTag}`;
}

export type ParsedDesignMaterialType =
  | { kind: 'published'; key: string; version: number }
  | { kind: 'draft'; key: string; draftTag: string };

/**
 * 解析设计组件类型名：
 * - design.Foo@2 -> published (version = 2)
 * - design.Foo@dev / design.Foo@draft-8f3a1c -> draft
 */
export function parseDesignMaterialType(type: string): ParsedDesignMaterialType | null {
  const pub = /^design\.([A-Z][A-Za-z0-9]{0,63})@(\d+)$/.exec(type);
  if (pub) {
    return { kind: 'published', key: pub[1]!, version: Number(pub[2]!) };
  }
  const draft = /^design\.([A-Z][A-Za-z0-9]{0,63})@(dev|draft-[a-zA-Z0-9_-]{3,48})$/.exec(type);
  if (draft) {
    return { kind: 'draft', key: draft[1]!, draftTag: draft[2]! };
  }
  return null;
}

/**
 * 从页面 Schema 中提取去重后的所有远程设计组件类型（design.*）
 */
export function collectDesignMaterialTypes(schema: RawPageData | WirePageData): string[] {
  const set = new Set<string>();
  for (const node of Object.values(schema.nodes)) {
    if (node.type.startsWith('design.')) {
      set.add(node.type);
    }
  }
  return [...set];
}

/**
 * 检查页面是否可以正式发布（不允许残留任何草稿组件或未填补缺口）
 */
export function auditPageForRelease(schema: RawPageData | WirePageData): {
  canRelease: boolean;
  blockingReasons: string[];
  publishedDesignTypes: string[];
} {
  const blockingReasons: string[] = [];
  const publishedDesignTypes = new Set<string>();

  for (const node of Object.values(schema.nodes)) {
    if (node.type === 'DesignGap') {
      blockingReasons.push(`节点 "${node.id}" 仍为待开发缺口（DesignGap）`);
      continue;
    }
    if (node.type.startsWith('design.')) {
      const parsed = parseDesignMaterialType(node.type);
      if (!parsed || parsed.kind === 'draft') {
        blockingReasons.push(`节点 "${node.id}" 引用了未发布的草稿组件 "${node.type}"`);
      } else {
        publishedDesignTypes.add(node.type);
      }
    }
  }

  return {
    canRelease: blockingReasons.length === 0,
    blockingReasons,
    publishedDesignTypes: [...publishedDesignTypes],
  };
}
