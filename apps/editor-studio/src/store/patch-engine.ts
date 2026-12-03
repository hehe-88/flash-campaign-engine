import type { ComponentNode, NodeId, PageData, SchemaPatch } from '@flash/schema-protocol';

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
 * 局部不可变（Immutable）状态更新核心：
 * 只浅拷贝 `schema.nodes` 映射及受影响的那 1～2 个节点对象，
 * 未受影响的兄弟组件保持严格引用相等（`===`），配合 React.memo / Zustand selector 实现 O(1) 精准重渲染。
 */
export function applyPatch(schema: PageData, patch: SchemaPatch): PageData {
  switch (patch.op) {
    case 'add_node': {
      const parent = schema.nodes[patch.parentId];
      if (!parent) return schema;

      const nextChildren = [...parent.childrenIds];
      const clampedIndex = Math.max(0, Math.min(patch.index, nextChildren.length));
      if (!nextChildren.includes(patch.node.id)) {
        nextChildren.splice(clampedIndex, 0, patch.node.id);
      }

      const incomingNodes: Record<NodeId, ComponentNode> = patch.subtree
        ? { ...patch.subtree }
        : { [patch.node.id]: patch.node };

      // 确保挂载根节点的 parentId 指向目标父容器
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
      if (!parent) return schema;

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
        props: {
          ...target.props,
          ...patch.nextProps,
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
      const target = schema.nodes[patch.nodeId];
      const fromParent = schema.nodes[patch.fromParentId];
      const toParent = schema.nodes[patch.toParentId];
      if (!target || !fromParent || !toParent) return schema;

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
 * 生成任意指令的精确数学逆向指令（Undo 倒放与 iframe 增量同步复用同一套 Patch 协议）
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
