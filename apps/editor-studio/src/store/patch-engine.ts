import {
  type ComponentNode,
  type NodeId,
  type PageData,
  type SchemaPatch,
  isContainerNodeType,
} from '@flash/schema-protocol';

/**
 * 迭代式收集指定节点及其所有后代节点（用于删除容器时斩草除根 & 保存 Undo 快照）
 */
export function collectSubtree(
  nodes: Record<NodeId, ComponentNode>,
  rootNodeId: NodeId,
): Record<NodeId, ComponentNode> {
  if (!nodes[rootNodeId]) {
    return {};
  }

  const subtree: Record<NodeId, ComponentNode> = {};
  const stack: NodeId[] = [rootNodeId];
  const visited = new Set<NodeId>();

  while (stack.length > 0) {
    const currentId = stack.pop()!;
    if (visited.has(currentId)) continue;
    visited.add(currentId);

    const currentNode = nodes[currentId];
    if (!currentNode) continue;

    subtree[currentId] = currentNode;
    for (const childId of currentNode.childrenIds) {
      stack.push(childId);
    }
  }

  return subtree;
}

/**
 * 沿 parentId 链向上迭代检查 `candidateAncestorId` 是否为 `targetId` 自身或其祖先。
 * 用于拦截“把父容器拖入自身或自身后代节点”引发的内存状态树成环漏洞。
 */
export function isAncestorOrSelf(
  nodes: Record<NodeId, ComponentNode>,
  candidateAncestorId: NodeId,
  targetId: NodeId,
): boolean {
  let cursor: NodeId | null = targetId;
  const visited = new Set<NodeId>();

  while (cursor !== null) {
    if (cursor === candidateAncestorId) {
      return true;
    }
    if (visited.has(cursor)) {
      break;
    }
    visited.add(cursor);
    cursor = nodes[cursor]?.parentId ?? null;
  }

  return false;
}

export function canMoveNode(schema: PageData, nodeId: NodeId, toParentId: NodeId): boolean {
  if (nodeId === schema.rootId) return false;
  const target = schema.nodes[nodeId];
  const toParent = schema.nodes[toParentId];
  if (!target || !target.parentId || !toParent) return false;
  if (!isContainerNodeType(toParent.type)) return false;
  if (isAncestorOrSelf(schema.nodes, nodeId, toParentId)) return false;
  return true;
}

/**
 * 局部不可变（Immutable）状态更新核心：
 * 只浅拷贝 `schema.nodes` 映射及受影响的那 1～2 个节点对象，
 * 未受影响的兄弟组件保持严格引用相等（`===`），配合 React.memo / Zustand selector 实现 O(1) 精准重渲染。
 */
export function applyPatch(schema: PageData, patch: SchemaPatch): PageData {
  switch (patch.op) {
    case 'add_node': {
      const parent = schema.nodes[patch.parentId];
      if (!parent || !isContainerNodeType(parent.type)) return schema;

      const nextChildren = [...parent.childrenIds];
      const clampedIndex = Math.max(0, Math.min(patch.index, nextChildren.length));
      if (!nextChildren.includes(patch.node.id)) {
        nextChildren.splice(clampedIndex, 0, patch.node.id);
      }

      const incomingNodes: Record<NodeId, ComponentNode> = patch.subtree
        ? { ...patch.subtree }
        : { [patch.node.id]: patch.node };

      incomingNodes[patch.node.id] = {
        ...patch.node,
        parentId: patch.parentId,
      };

      return {
        ...schema,
        nodes: {
          ...schema.nodes,
          ...incomingNodes,
          [parent.id]: {
            ...parent,
            childrenIds: nextChildren,
          },
        },
      };
    }

    case 'remove_node': {
      const parent = schema.nodes[patch.parentId];
      if (!parent || patch.nodeId === schema.rootId) return schema;

      const nextNodes: Record<NodeId, ComponentNode> = { ...schema.nodes };
      for (const id of Object.keys(patch.removedSubtree)) {
        delete nextNodes[id];
      }
      delete nextNodes[patch.nodeId];

      nextNodes[parent.id] = {
        ...parent,
        childrenIds: parent.childrenIds.filter((id) => id !== patch.nodeId),
      };

      return {
        ...schema,
        nodes: nextNodes,
      };
    }

    case 'update_props': {
      const target = schema.nodes[patch.nodeId];
      if (!target) return schema;

      const updatedNode = {
        ...target,
        // 若该节点最初由 AI 生成，被人工修改属性后自动迁移状态为 'ai-edited'，精准统计直通率与微调保留率
        origin:
          target.origin === 'ai' && '__markAiEdited' in patch.nextProps
            ? 'ai-edited'
            : target.origin,
        props: {
          ...target.props,
          ...Object.fromEntries(
            Object.entries(patch.nextProps).filter(([k]) => k !== '__markAiEdited'),
          ),
        },
      } as ComponentNode;

      return {
        ...schema,
        nodes: {
          ...schema.nodes,
          [target.id]: updatedNode,
        },
      };
    }

    case 'move_node': {
      if (!canMoveNode(schema, patch.nodeId, patch.toParentId)) {
        return schema;
      }

      const target = schema.nodes[patch.nodeId]!;
      const fromParent = schema.nodes[patch.fromParentId];
      const toParent = schema.nodes[patch.toParentId]!;
      if (!fromParent) return schema;

      if (patch.fromParentId === patch.toParentId) {
        const list = fromParent.childrenIds.filter((id) => id !== patch.nodeId);
        const clampedTo = Math.max(0, Math.min(patch.toIndex, list.length));
        list.splice(clampedTo, 0, patch.nodeId);

        return {
          ...schema,
          nodes: {
            ...schema.nodes,
            [fromParent.id]: {
              ...fromParent,
              childrenIds: list,
            },
          },
        };
      }

      const nextFromChildren = fromParent.childrenIds.filter((id) => id !== patch.nodeId);
      const nextToChildren = toParent.childrenIds.filter((id) => id !== patch.nodeId);
      const clampedTo = Math.max(0, Math.min(patch.toIndex, nextToChildren.length));
      nextToChildren.splice(clampedTo, 0, patch.nodeId);

      return {
        ...schema,
        nodes: {
          ...schema.nodes,
          [fromParent.id]: {
            ...fromParent,
            childrenIds: nextFromChildren,
          },
          [toParent.id]: {
            ...toParent,
            childrenIds: nextToChildren,
          },
          [target.id]: {
            ...target,
            parentId: patch.toParentId,
          },
        },
      };
    }
  }
}

/**
 * 生成任意指令的精确数学逆向指令（单步 Undo、AI 事务级批量回滚与 iframe 增量同步共用同一协议）
 */
export function invertPatch(patch: SchemaPatch): SchemaPatch {
  switch (patch.op) {
    case 'add_node':
      return {
        op: 'remove_node',
        parentId: patch.parentId,
        index: patch.index,
        nodeId: patch.node.id,
        removedSubtree: patch.subtree ?? { [patch.node.id]: patch.node },
      };

    case 'remove_node': {
      const rootRemoved = patch.removedSubtree[patch.nodeId];
      if (!rootRemoved) {
        throw new Error(`Broken remove_node patch: missing node "${patch.nodeId}" in removedSubtree`);
      }
      return {
        op: 'add_node',
        parentId: patch.parentId,
        index: patch.index,
        node: rootRemoved,
        subtree: patch.removedSubtree,
      };
    }

    case 'update_props':
      return {
        op: 'update_props',
        nodeId: patch.nodeId,
        prevProps: patch.nextProps,
        nextProps: patch.prevProps,
      };

    case 'move_node':
      return {
        op: 'move_node',
        nodeId: patch.nodeId,
        fromParentId: patch.toParentId,
        fromIndex: patch.toIndex,
        toParentId: patch.fromParentId,
        toIndex: patch.fromIndex,
      };
  }
}
