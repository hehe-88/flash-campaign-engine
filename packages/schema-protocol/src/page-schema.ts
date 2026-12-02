import { z } from 'zod';
import { ComponentNodeSchema, NodeIdSchema } from './materials.js';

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
 * 双向索引扁平树的 6 类结构异常枚举
 */
export type TreeIssueCode =
  | 'KEY_ID_MISMATCH'      // nodes[key].id !== key
  | 'INVALID_ROOT'         // rootId 不存在、根节点 type !== 'PageRoot' 或根节点 parentId !== null
  | 'DANGLING_CHILD'       // childrenIds 中引用了 nodes 里不存在的节点 ID
  | 'BROKEN_PARENT_LINK'   // 父节点 childrenIds 指向了 child，但 child.parentId !== parent.id
  | 'CYCLE_OR_SHARED_NODE' // 出现环路 (A -> B -> A) 或同一子节点被多个父节点同时引用
  | 'ORPHAN_NODE';         // nodes 表中存在从 rootId 出发不可达的残留孤儿节点

export interface TreeValidationIssue {
  code: TreeIssueCode;
  nodeId: string;
  message: string;
}

/**
 * ✍️ TODO (Task 1.2)：亲手实现双向索引扁平树的 O(N) 图不变量校验器
 *
 * 为什么必须做这一步？
 * 扁平哈希表虽然换来了 O(1) 查找与局部更新，但一旦持久化 JSON 被脏改或 AI 流式生成出现幻觉（例如形成环路 A -> B -> A），
 * C 端 Node SSR 递归渲染组件树时会直接触发 `Maximum call stack size exceeded` 导致整个渲染进程崩溃！
 *
 * 校验要求（返回所有发现的异常，若完全合法则返回空数组 `[]`）：
 * 1. 【KEY_ID_MISMATCH】：检查 `Object.entries(schema.nodes)`，若字典键 `key !== node.id`，记录异常（nodeId 填 `key`）。
 * 2. 【INVALID_ROOT】：检查 `root = schema.nodes[schema.rootId]`，若不存在、`root.type !== 'PageRoot'` 或 `root.parentId !== null`，
 *    记录 `INVALID_ROOT`（nodeId 填 `schema.rootId`）并可直接 `return issues`（没有合法根节点无需继续遍历）。
 * 3. 【DFS / BFS 遍历树边】（维护 `visited = new Set<string>([schema.rootId])`）：
 *    从 `root` 开始遍历每个节点 `curr` 的 `curr.childrenIds`：
 *    - 若 `schema.nodes[childId]` 不存在 -> 记录 `DANGLING_CHILD`（nodeId 填 `curr.id`）；
 *    - 若 `visited.has(childId)` -> 说明存在环路或共享子节点！记录 `CYCLE_OR_SHARED_NODE`（nodeId 填 `childId`），且**绝不能再次递归进入**；
 *    - 若 `childNode.parentId !== curr.id` -> 记录 `BROKEN_PARENT_LINK`（nodeId 填 `childId`）；
 *    - 正常情况下将 `childId` 加入 `visited` 并递归/入队检查该子节点（即使 parentId 失配，也可加入 visited 后继续或按需处理，避免误报成孤儿）。
 * 4. 【ORPHAN_NODE】：遍历结束后，检查 `schema.nodes` 中所有未被 `visited` 覆盖的节点 key，记录 `ORPHAN_NODE`（nodeId 填该 `key`）。
 */
export function validatePageTree(_schema: RawPageData): TreeValidationIssue[] {
  const issueArray = [] as TreeValidationIssue[]
  for (const [key, node] of Object.entries(_schema.nodes)) {
    if (node.id !== key) {
      issueArray.push({
        code: 'KEY_ID_MISMATCH',
        nodeId: key,
        message: 'nodes[key].id !== key',
      })
    }
  }
  const root = _schema.nodes[_schema.rootId]
  if (!root || root.type !== 'PageRoot' || root.parentId !== null) {
    issueArray.push({
      code: 'INVALID_ROOT',
      nodeId: _schema.rootId,
      message: 'rootId 不存在、根节点 type !== \'PageRoot\' 或根节点 parentId !== null',
    })
    return issueArray
  }

  const visited = new Set<string>()
  function back(nodeId: string) {
    visited.add(nodeId)
    _schema.nodes[nodeId]?.childrenIds.forEach(childId => {
      if (!_schema.nodes[childId]) {
        issueArray.push({
          code: 'DANGLING_CHILD',
          nodeId: childId,
          message: 'childrenIds 中引用了 nodes 里不存在的节点 ID',
        })
        return
      }
      if (visited.has(childId)) {
        issueArray.push({
          code: 'CYCLE_OR_SHARED_NODE',
          nodeId: childId,
          message: '出现环路 (A -> B -> A) 或同一子节点被多个父节点同时引用',
        })
        return
      }
      if (_schema.nodes[childId]?.parentId !== nodeId) {
        issueArray.push({
          code: 'BROKEN_PARENT_LINK',
          nodeId: childId,
          message: '父节点 childrenIds 指向了 child，但 child.parentId !== parent.id',
        })
      }
      back(childId)
    })
  }
  back(_schema.nodes[_schema.rootId]!.id)

  for (const [key, node] of Object.entries(_schema.nodes)) {
    if (!visited.has(key)) {
      issueArray.push({
        code: 'ORPHAN_NODE',
        nodeId: node.id,
        message: 'nodes 表中存在从 rootId 出发不可达的残留孤儿节点'
      })
    }
  }
  return issueArray.length > 0 ? issueArray : []
}

/**
 * ✍️ TODO (Task 1.2)：将 `validatePageTree` 接入 `RawPageSchema.superRefine`
 *
 * 当 `validatePageTree(data)` 返回非空数组时，遍历每个 `issue` 调用 `ctx.addIssue`：
 * ```ts
 * ctx.addIssue({
 *   code: z.ZodIssueCode.custom,
 *   path: ['nodes', issue.nodeId],
 *   message: `[${issue.code}] ${issue.message}`,
 * });
 * ```
 */
export const PageSchema = RawPageSchema.superRefine((_data, _ctx) => {
  validatePageTree(_data).forEach(issue => {
    _ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['nodes', issue.nodeId],
      message: `[${issue.code}] ${issue.message}`
    })
  })
});

export type PageData = z.infer<typeof PageSchema>;
