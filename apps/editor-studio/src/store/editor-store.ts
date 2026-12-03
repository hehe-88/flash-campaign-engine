import type { ComponentNode, NodeId, PageData, SchemaPatch } from '@flash/schema-protocol';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { applyPatch, collectSubtree, invertPatch } from './patch-engine.js';

export const MAX_HISTORY_STEPS = 50;
export const DEFAULT_COALESCE_WINDOW_MS = 500;

export interface HistoryEntry {
  patch: SchemaPatch;
  timestamp: number;
}

export interface DispatchOptions {
  /** 连续修改同一组件属性时的历史合并时间窗（毫秒），默认 500ms；传 0 表示不合并 */
  coalesceWindowMs?: number;
  /** 注入当前时间戳（默认 Date.now()，支持单测精确控制时间流逝） */
  now?: number;
}

export type PatchListener = (patch: SchemaPatch, nextSchema: PageData) => void;

export interface EditorStoreState {
  schema: PageData;
  selectedNodeId: NodeId | null;
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];

  loadSchema: (schema: PageData) => void;
  selectNode: (nodeId: NodeId | null) => void;
  dispatchPatch: (patch: SchemaPatch, options?: DispatchOptions) => void;
  addNode: (parentId: NodeId, node: ComponentNode, index?: number) => void;
  removeNode: (nodeId: NodeId) => void;
  updateNodeProps: (
    nodeId: NodeId,
    partialProps: Record<string, unknown>,
    options?: DispatchOptions,
  ) => void;
  moveNode: (nodeId: NodeId, toParentId: NodeId, toIndex: number) => void;
  undo: () => void;
  redo: () => void;
  subscribePatch: (listener: PatchListener) => () => void;
}

export function createInitialPage(title = '未命名大促会场'): PageData {
  return {
    version: 1,
    rootId: 'root',
    nodes: {
      root: {
        id: 'root',
        type: 'PageRoot',
        parentId: null,
        childrenIds: [],
        props: {
          title,
          backgroundColor: '#f5f5f5',
        },
      },
    },
  };
}

export function createEditorStore(initialSchema: PageData = createInitialPage()) {
  const patchListeners = new Set<PatchListener>();
  const notifyPatch = (patch: SchemaPatch, nextSchema: PageData) => {
    for (const listener of patchListeners) {
      listener(patch, nextSchema);
    }
  };

  return createStore<EditorStoreState>((set, get) => ({
    schema: initialSchema,
    selectedNodeId: null,
    undoStack: [],
    redoStack: [],

    loadSchema: (schema) =>
      set({
        schema,
        selectedNodeId: null,
        undoStack: [],
        redoStack: [],
      }),

    selectNode: (nodeId) => set({ selectedNodeId: nodeId }),

    subscribePatch: (listener) => {
      patchListeners.add(listener);
      return () => {
        patchListeners.delete(listener);
      };
    },

    dispatchPatch: (patch, options) => {
      const now = options?.now ?? Date.now();
      const coalesceWindowMs = options?.coalesceWindowMs ?? DEFAULT_COALESCE_WINDOW_MS;
      const state = get();
      const nextSchema = applyPatch(state.schema, patch);

      let nextUndoStack: HistoryEntry[];
      const top = state.undoStack[state.undoStack.length - 1];

      // 500ms 时间窗原地合并：连续敲字修改同一组件属性时，保留最早 prevProps，覆盖最新 nextProps
      if (
        coalesceWindowMs > 0 &&
        patch.op === 'update_props' &&
        top &&
        top.patch.op === 'update_props' &&
        top.patch.nodeId === patch.nodeId &&
        now - top.timestamp <= coalesceWindowMs
      ) {
        const mergedEntry: HistoryEntry = {
          timestamp: now,
          patch: {
            op: 'update_props',
            nodeId: patch.nodeId,
            prevProps: {
              ...patch.prevProps,
              ...top.patch.prevProps,
            },
            nextProps: {
              ...top.patch.nextProps,
              ...patch.nextProps,
            },
          },
        };
        nextUndoStack = [...state.undoStack.slice(0, -1), mergedEntry];
      } else {
        nextUndoStack = [...state.undoStack, { patch, timestamp: now }];
        if (nextUndoStack.length > MAX_HISTORY_STEPS) {
          nextUndoStack = nextUndoStack.slice(nextUndoStack.length - MAX_HISTORY_STEPS);
        }
      }

      set({
        schema: nextSchema,
        undoStack: nextUndoStack,
        // 历史分叉截断：一旦产生新的正向操作，立即清空 redoStack
        redoStack: [],
      });

      notifyPatch(patch, nextSchema);
    },

    addNode: (parentId, node, index) => {
      const parent = get().schema.nodes[parentId];
      if (!parent) return;
      const targetIndex = index ?? parent.childrenIds.length;
      get().dispatchPatch({
        op: 'add_node',
        parentId,
        index: targetIndex,
        node: {
          ...node,
          parentId,
        },
      });
    },

    removeNode: (nodeId) => {
      const state = get();
      if (nodeId === state.schema.rootId) return;

      const target = state.schema.nodes[nodeId];
      if (!target || !target.parentId) return;

      const parent = state.schema.nodes[target.parentId];
      if (!parent) return;

      const index = parent.childrenIds.indexOf(nodeId);
      if (index === -1) return;

      const removedSubtree = collectSubtree(state.schema.nodes, nodeId);
      if (state.selectedNodeId && removedSubtree[state.selectedNodeId]) {
        set({ selectedNodeId: null });
      }

      state.dispatchPatch({
        op: 'remove_node',
        parentId: parent.id,
        index,
        nodeId,
        removedSubtree,
      });
    },

    updateNodeProps: (nodeId, partialProps, options) => {
      const target = get().schema.nodes[nodeId];
      if (!target) return;

      const prevProps: Record<string, unknown> = {};
      const currentProps = target.props as Record<string, unknown>;
      for (const key of Object.keys(partialProps)) {
        prevProps[key] = currentProps[key];
      }

      get().dispatchPatch(
        {
          op: 'update_props',
          nodeId,
          prevProps,
          nextProps: partialProps,
        },
        options,
      );
    },

    moveNode: (nodeId, toParentId, toIndex) => {
      const state = get();
      if (nodeId === state.schema.rootId) return;

      const target = state.schema.nodes[nodeId];
      if (!target || !target.parentId) return;

      const fromParent = state.schema.nodes[target.parentId];
      const toParent = state.schema.nodes[toParentId];
      if (!fromParent || !toParent) return;

      const fromIndex = fromParent.childrenIds.indexOf(nodeId);
      if (fromIndex === -1) return;

      state.dispatchPatch({
        op: 'move_node',
        nodeId,
        fromParentId: fromParent.id,
        fromIndex,
        toParentId,
        toIndex,
      });
    },

    undo: () => {
      const state = get();
      if (state.undoStack.length === 0) return;

      const entry = state.undoStack[state.undoStack.length - 1]!;
      const inverse = invertPatch(entry.patch);
      const nextSchema = applyPatch(state.schema, inverse);

      set({
        schema: nextSchema,
        undoStack: state.undoStack.slice(0, -1),
        redoStack: [...state.redoStack, entry],
      });

      notifyPatch(inverse, nextSchema);
    },

    redo: () => {
      const state = get();
      if (state.redoStack.length === 0) return;

      const entry = state.redoStack[state.redoStack.length - 1]!;
      const nextSchema = applyPatch(state.schema, entry.patch);

      set({
        schema: nextSchema,
        undoStack: [...state.undoStack, entry],
        redoStack: state.redoStack.slice(0, -1),
      });

      notifyPatch(entry.patch, nextSchema);
    },
  }));
}

export const editorStore = createEditorStore();

export function useEditorStore<TSlice>(selector: (state: EditorStoreState) => TSlice): TSlice {
  return useStore(editorStore, selector);
}
