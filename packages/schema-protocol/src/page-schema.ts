import { z } from 'zod';
import { materialRegistry } from './material-registry.js';
import { ComponentNodeSchema, NodeIdSchema, isContainerNodeType } from './materials.js';

/**
 * 页面组件树最大合法嵌套深度（防御极端超深单链导致 SSR 栈溢出）
 */
export const MAX_TREE_DEPTH = 32;

/**
 * 基础语法层面的页面 Schema
 */
export const RawPageSchema = z.object({
  version: z.literal(1).default(1),
  rootId: NodeIdSchema,
  nodes: z.record(NodeIdSchema, ComponentNodeSchema),
});

export type RawPageData = z.infer<typeof RawPageSchema>;

export type TreeIssueCode =
  | 'KEY_ID_MISMATCH'
  | 'INVALID_ROOT'
  | 'LEAF_HAS_CHILDREN'
  | 'DANGLING_CHILD'
  | 'BROKEN_PARENT_LINK'
  | 'CYCLE_OR_SHARED_NODE'
  | 'MAX_DEPTH_EXCEEDED'
  | 'ORPHAN_NODE';

export interface TreeValidationIssue {
  code: TreeIssueCode;
  nodeId: string;
  message: string;
}

/**
 * 双向索引扁平树的 O(N) 图不变量校验器（显式堆内存栈迭代实现，基于 MaterialRegistry 动态判定容器合法性）
 */
export function validatePageTree(schema: RawPageData): TreeValidationIssue[] {
  const issues: TreeValidationIssue[] = [];

  for (const [key, node] of Object.entries(schema.nodes)) {
    if (node.id !== key) {
      issues.push({
        code: 'KEY_ID_MISMATCH',
        nodeId: key,
        message: `字典键 "${key}" 与节点内部 id "${node.id}" 不一致`,
      });
    }
  }

  const root = schema.nodes[schema.rootId];
  if (!root || root.type !== 'PageRoot' || root.parentId !== null) {
    issues.push({
      code: 'INVALID_ROOT',
      nodeId: schema.rootId,
      message: 'rootId 不存在、根节点类型不是 PageRoot，或根节点 parentId 不为 null',
    });
    return issues;
  }

  const visited = new Set<string>([schema.rootId]);
  const stack: Array<{ id: string; depth: number }> = [{ id: schema.rootId, depth: 0 }];

  while (stack.length > 0) {
    const current = stack.pop()!;
    const currNode = schema.nodes[current.id];
    if (!currNode) continue;

    if (current.depth > MAX_TREE_DEPTH) {
      issues.push({
        code: 'MAX_DEPTH_EXCEEDED',
        nodeId: current.id,
        message: `组件树嵌套深度超过安全上限 ${MAX_TREE_DEPTH}`,
      });
      continue;
    }

    if (!isContainerNodeType(currNode.type) && currNode.childrenIds.length > 0) {
      issues.push({
        code: 'LEAF_HAS_CHILDREN',
        nodeId: current.id,
        message: `叶子组件 "${currNode.id}" (${currNode.type}) 不允许挂载子节点`,
      });
    }

    for (const childId of currNode.childrenIds) {
      const childNode = schema.nodes[childId];
      if (!childNode) {
        issues.push({
          code: 'DANGLING_CHILD',
          nodeId: current.id,
          message: `节点 "${current.id}" 的 childrenIds 引用了不存在的子节点 "${childId}"`,
        });
        continue;
      }

      if (visited.has(childId)) {
        issues.push({
          code: 'CYCLE_OR_SHARED_NODE',
          nodeId: childId,
          message: `检测到环路或子节点 "${childId}" 被多个父节点重复引用`,
        });
        continue;
      }

      if (childNode.parentId !== current.id) {
        issues.push({
          code: 'BROKEN_PARENT_LINK',
          nodeId: childId,
          message: `子节点 "${childId}" 的 parentId ("${String(childNode.parentId)}") 与父节点 "${current.id}" 失配`,
        });
      }

      visited.add(childId);
      stack.push({ id: childId, depth: current.depth + 1 });
    }
  }

  for (const key of Object.keys(schema.nodes)) {
    if (!visited.has(key)) {
      issues.push({
        code: 'ORPHAN_NODE',
        nodeId: key,
        message: `节点 "${key}" 无法从根节点到达，属于残留孤儿节点`,
      });
    }
  }

  return issues;
}

export const PageSchema = RawPageSchema.superRefine((data, ctx) => {
  for (const issue of validatePageTree(data)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['nodes', issue.nodeId],
      message: `[${issue.code}] ${issue.message}`,
    });
  }
});

export type PageData = z.infer<typeof PageSchema>;

/**
 * 通用 O(N) 外部数据源引用提取器：
 * 遍历页面节点并查询 MaterialRegistry 中各组件声明的 `resource-ref` 字段，
 * 自动按 provider 分组提取去重后的资源 ID 列表（接入新插件数据源时零代码修改）。
 */
export function extractBoundResources(schema: RawPageData): Record<string, string[]> {
  const grouped = new Map<string, Set<string>>();

  for (const node of Object.values(schema.nodes)) {
    const refFields = materialRegistry.getResourceRefFields(node.type);
    if (refFields.length === 0) continue;

    const propsRecord = node.props as Record<string, unknown>;
    for (const field of refFields) {
      let bucket = grouped.get(field.provider);
      if (!bucket) {
        bucket = new Set<string>();
        grouped.set(field.provider, bucket);
      }

      const rawVal = propsRecord[field.key];
      if (field.multiple && Array.isArray(rawVal)) {
        for (const item of rawVal) {
          if (typeof item === 'string' && item.length > 0) {
            bucket.add(item);
          }
        }
      } else if (!field.multiple && typeof rawVal === 'string' && rawVal.length > 0) {
        bucket.add(rawVal);
      }
    }
  }

  const result: Record<string, string[]> = {};
  for (const [provider, idSet] of grouped.entries()) {
    if (idSet.size > 0) {
      result[provider] = Array.from(idSet);
    }
  }
  return result;
}
