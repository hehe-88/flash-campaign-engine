import { z } from 'zod';
import { ComponentNodeSchema, NodeIdSchema } from './materials.js';

/**
 * 页面组件树最大合法嵌套深度（防御极端超深单链攻击）
 */
export const MAX_TREE_DEPTH = 32;

/**
 * 基础语法层面的页面 Schema（仅校验单个节点内部字段合法性，尚未校验图拓扑结构）
 */
export const RawPageSchema = z.object({
  version: z.literal(1).default(1),
  rootId: NodeIdSchema,
  nodes: z.record(NodeIdSchema, ComponentNodeSchema),
});

export type RawPageData = z.infer<typeof RawPageSchema>;

/**
 * 双向索引扁平树的拓扑异常枚举
 */
export type TreeIssueCode =
  | 'KEY_ID_MISMATCH'      // nodes[key].id !== key
  | 'INVALID_ROOT'         // rootId 不存在、根节点 type !== 'PageRoot' 或根节点 parentId !== null
  | 'DANGLING_CHILD'       // childrenIds 中引用了 nodes 里不存在的节点 ID
  | 'BROKEN_PARENT_LINK'   // 父节点 childrenIds 指向了 child，但 child.parentId !== parent.id
  | 'CYCLE_OR_SHARED_NODE' // 出现环路 (A -> B -> A) 或同一子节点被多个父节点同时引用
  | 'MAX_DEPTH_EXCEEDED'   // 树深度超过 MAX_TREE_DEPTH (32)
  | 'ORPHAN_NODE';         // nodes 表中存在从 rootId 出发不可达的残留孤儿节点

export interface TreeValidationIssue {
  code: TreeIssueCode;
  nodeId: string;
  message: string;
}

/**
 * 双向索引扁平树的 O(N) 图不变量校验器（显式堆内存栈迭代实现，彻底免疫 V8 调用栈溢出）
 */
export function validatePageTree(schema: RawPageData): TreeValidationIssue[] {
  const issues: TreeValidationIssue[] = [];

  // 1. 校验字典 key 与节点内部 id 一致性
  for (const [key, node] of Object.entries(schema.nodes)) {
    if (node.id !== key) {
      issues.push({
        code: 'KEY_ID_MISMATCH',
        nodeId: key,
        message: `字典键 "${key}" 与节点内部 id "${node.id}" 不一致`,
      });
    }
  }

  // 2. 校验根节点存在性、类型与顶层指针
  const root = schema.nodes[schema.rootId];
  if (!root || root.type !== 'PageRoot' || root.parentId !== null) {
    issues.push({
      code: 'INVALID_ROOT',
      nodeId: schema.rootId,
      message: 'rootId 不存在、根节点类型不是 PageRoot，或根节点 parentId 不为 null',
    });
    return issues;
  }

  // 3. 基于显式栈（Heap Stack）做迭代 DFS，检测悬空引用、环路/多父共享、父子双向指针失配及超深嵌套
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

  // 4. 扫描所有从 rootId 不可达的孤儿节点（含非连通子环）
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
