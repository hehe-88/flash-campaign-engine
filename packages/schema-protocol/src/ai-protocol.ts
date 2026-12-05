import { z } from 'zod';
import { type ComponentNode, ComponentNodeSchema, type NodeId, NodeIdSchema } from './materials.js';

/**
 * Schema 树局部增量 Patch 协议（用于编辑器 Undo/Redo 与事务级原子替换）
 */
export type SchemaPatch =
  | {
      op: 'add_node';
      parentId: NodeId;
      index: number;
      node: ComponentNode;
      subtree?: Record<NodeId, ComponentNode>;
    }
  | {
      op: 'remove_node';
      parentId: NodeId;
      index: number;
      nodeId: NodeId;
      removedSubtree: Record<NodeId, ComponentNode>;
    }
  | {
      op: 'update_props';
      nodeId: NodeId;
      prevProps: Record<string, unknown>;
      nextProps: Record<string, unknown>;
    }
  | {
      op: 'move_node';
      nodeId: NodeId;
      fromParentId: NodeId;
      fromIndex: number;
      toParentId: NodeId;
      toIndex: number;
    };

/**
 * 页面结构操作指令协议
 */
export const AiRawCommandSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('page_init'),
    title: z.string().min(1),
    backgroundColor: z.string().optional(),
  }),
  z.object({
    op: z.literal('add_node'),
    parentId: NodeIdSchema,
    index: z.number().int().nonnegative().optional(),
    node: ComponentNodeSchema,
  }),
  z.object({
    op: z.literal('update_props'),
    nodeId: NodeIdSchema,
    props: z.record(z.string(), z.unknown()),
  }),
  z.object({
    op: z.literal('move_node'),
    nodeId: NodeIdSchema,
    toParentId: NodeIdSchema,
    toIndex: z.number().int().nonnegative(),
  }),
  z.object({
    op: z.literal('remove_node'),
    nodeId: NodeIdSchema,
  }),
]);

export type AiRawCommand = z.infer<typeof AiRawCommandSchema>;
