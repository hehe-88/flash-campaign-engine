import {
  type AiRawCommand,
  type ComponentNode,
  type NodeId,
  type PageData,
  type SchemaPatch,
  isContainerNodeType,
} from '@flash/schema-protocol';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { applyPatch, canMoveNode, collectSubtree, invertPatch } from './patch-engine.js';

export const MAX_HISTORY_STEPS = 50;
export const DEFAULT_COALESCE_WINDOW_MS = 500;

export type HistorySource = 'user' | 'ai';

export interface HistoryEntry {
  id: string;
  label: string;
  source: HistorySource;
  /** 单步人工操作含 1 条 Patch；AI 一轮对话流式产生的多步变更打包为同一事务数组 */
  patches: SchemaPatch[];
  timestamp: number;
}

export interface ActiveTransaction {
  id: string;
  label: string;
  source: HistorySource;
  patches: SchemaPatch[];
  startedAt: number;
}

export interface DispatchOptions {
  /** 连续修改同一组件属性时的历史合并时间窗（毫秒），默认 500ms；传 0 表示不合并 */
  coalesceWindowMs?: number;
  /** 注入当前时间戳（默认 Date.now()，支持单测精确控制时间流逝） */
  now?: number;
  label?: string;
  source?: HistorySource;
}

export type PatchListener = (patch: SchemaPatch, nextSchema: PageData) => void;

export interface CopilotSessionStats {
  aiTransactionsCommitted: number;
  aiTransactionsUndone: number;
  lastTtftMs: number | null;
  lastTotalMs: number | null;
  lastToolCalls: number;
}

export interface EditorStoreState {
  schema: PageData;
  selectedNodeId: NodeId | null;
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
  activeTransaction: ActiveTransaction | null;
  copilotStats: CopilotSessionStats;

  loadSchema: (schema: PageData) => void;
  selectNode: (nodeId: NodeId | null) => void;
  recordAiRunMetrics: (metrics: { ttftMs: number | null; totalMs: number; toolCallCount: number }) => void;
  dispatchPatch: (patch: SchemaPatch, options?: DispatchOptions) => boolean;
  beginTransaction: (meta: { label: string; source?: HistorySource; now?: number }) => void;
  commitTransaction: (finalLabel?: string) => boolean;
  abortTransaction: () => void;
  applyAiCommand: (command: AiRawCommand) => boolean;
  addNode: (parentId: NodeId, node: ComponentNode, index?: number) => boolean;
  removeNode: (nodeId: NodeId) => boolean;
  updateNodeProps: (
    nodeId: NodeId,
    partialProps: Record<string, unknown>,
    options?: DispatchOptions,
  ) => boolean;
  moveNode: (nodeId: NodeId, toParentId: NodeId, toIndex: number) => boolean;
  undo: () => void;
  redo: () => void;
  subscribePatch: (listener: PatchListener) => () => void;
}

let historySeq = 0;
function nextHistoryId(prefix: string): string {
  historySeq += 1;
  return `${prefix}_${Date.now().toString(36)}_${historySeq}`;
}

function defaultPatchLabel(patch: SchemaPatch): string {
  switch (patch.op) {
    case 'add_node':
      return `添加 ${patch.node.type}`;
    case 'remove_node':
      return `删除组件 #${patch.nodeId.slice(0, 8)}`;
    case 'update_props':
      return `调整属性 #${patch.nodeId.slice(0, 8)}`;
    case 'move_node':
      return `移动节点 #${patch.nodeId.slice(0, 8)}`;
  }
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
    activeTransaction: null,
    copilotStats: {
      aiTransactionsCommitted: 0,
      aiTransactionsUndone: 0,
      lastTtftMs: null,
      lastTotalMs: null,
      lastToolCalls: 0,
    },

    loadSchema: (schema) =>
      set((s) => ({
        schema,
        selectedNodeId: null,
        undoStack: [],
        redoStack: [],
        activeTransaction: null,
        copilotStats: s.copilotStats,
      })),

    selectNode: (nodeId) => set({ selectedNodeId: nodeId }),

    recordAiRunMetrics: (metrics) =>
      set((s) => ({
        copilotStats: {
          ...s.copilotStats,
          lastTtftMs: metrics.ttftMs,
          lastTotalMs: metrics.totalMs,
          lastToolCalls: metrics.toolCallCount,
        },
      })),

    subscribePatch: (listener) => {
      patchListeners.add(listener);
      return () => {
        patchListeners.delete(listener);
      };
    },

    beginTransaction: ({ label, source = 'ai', now }) => {
      const current = get().activeTransaction;
      if (current) {
        get().commitTransaction();
      }
      set({
        activeTransaction: {
          id: nextHistoryId('tx'),
          label,
          source,
          patches: [],
          startedAt: now ?? Date.now(),
        },
      });
    },

    commitTransaction: (finalLabel) => {
      const state = get();
      const tx = state.activeTransaction;
      if (!tx) return false;

      if (tx.patches.length === 0) {
        set({ activeTransaction: null });
        return false;
      }

      const entry: HistoryEntry = {
        id: tx.id,
        label: finalLabel ?? tx.label,
        source: tx.source,
        patches: tx.patches,
        timestamp: Date.now(),
      };

      let nextUndoStack = [...state.undoStack, entry];
      if (nextUndoStack.length > MAX_HISTORY_STEPS) {
        nextUndoStack = nextUndoStack.slice(nextUndoStack.length - MAX_HISTORY_STEPS);
      }

      set({
        undoStack: nextUndoStack,
        redoStack: [],
        activeTransaction: null,
        copilotStats:
          tx.source === 'ai'
            ? {
                ...state.copilotStats,
                aiTransactionsCommitted: state.copilotStats.aiTransactionsCommitted + 1,
              }
            : state.copilotStats,
      });
      return true;
    },

    abortTransaction: () => {
      const state = get();
      const tx = state.activeTransaction;
      if (!tx) return;

      let cursorSchema = state.schema;
      const appliedInverses: Array<{ inverse: SchemaPatch; schema: PageData }> = [];

      for (let i = tx.patches.length - 1; i >= 0; i--) {
        const inverse = invertPatch(tx.patches[i]!);
        cursorSchema = applyPatch(cursorSchema, inverse);
        appliedInverses.push({ inverse, schema: cursorSchema });
      }

      set({
        schema: cursorSchema,
        activeTransaction: null,
      });

      for (const item of appliedInverses) {
        notifyPatch(item.inverse, item.schema);
      }
    },

    dispatchPatch: (patch, options) => {
      const now = options?.now ?? Date.now();
      const coalesceWindowMs = options?.coalesceWindowMs ?? DEFAULT_COALESCE_WINDOW_MS;
      const source = options?.source ?? 'user';
      const state = get();
      const nextSchema = applyPatch(state.schema, patch);

      if (nextSchema === state.schema) {
        return false;
      }

      // 若当前处于 AI 流式事务中：实时变更画布并同步 iframe，但暂存至事务批次内不单独压栈
      if (state.activeTransaction) {
        set({
          schema: nextSchema,
          activeTransaction: {
            ...state.activeTransaction,
            patches: [...state.activeTransaction.patches, patch],
          },
          redoStack: [],
        });
        notifyPatch(patch, nextSchema);
        return true;
      }

      let nextUndoStack: HistoryEntry[];
      const top = state.undoStack[state.undoStack.length - 1];
      const topSinglePatch = top && top.patches.length === 1 ? top.patches[0] : null;

      // 500ms 时间窗原地合并：人工连续敲字修改同一组件属性时，保留最早 prevProps，覆盖最新 nextProps
      if (
        source === 'user' &&
        coalesceWindowMs > 0 &&
        patch.op === 'update_props' &&
        top &&
        top.source === 'user' &&
        topSinglePatch &&
        topSinglePatch.op === 'update_props' &&
        topSinglePatch.nodeId === patch.nodeId &&
        now - top.timestamp <= coalesceWindowMs
      ) {
        const mergedPatch: SchemaPatch = {
          op: 'update_props',
          nodeId: patch.nodeId,
          prevProps: {
            ...patch.prevProps,
            ...topSinglePatch.prevProps,
          },
          nextProps: {
            ...topSinglePatch.nextProps,
            ...patch.nextProps,
          },
        };
        const mergedEntry: HistoryEntry = {
          ...top,
          timestamp: now,
          patches: [mergedPatch],
        };
        nextUndoStack = [...state.undoStack.slice(0, -1), mergedEntry];
      } else {
        const entry: HistoryEntry = {
          id: nextHistoryId('hist'),
          label: options?.label ?? defaultPatchLabel(patch),
          source,
          patches: [patch],
          timestamp: now,
        };
        nextUndoStack = [...state.undoStack, entry];
        if (nextUndoStack.length > MAX_HISTORY_STEPS) {
          nextUndoStack = nextUndoStack.slice(nextUndoStack.length - MAX_HISTORY_STEPS);
        }
      }

      set({
        schema: nextSchema,
        undoStack: nextUndoStack,
        redoStack: [],
      });

      notifyPatch(patch, nextSchema);
      return true;
    },

    applyAiCommand: (command) => {
      const state = get();
      switch (command.op) {
        case 'page_init': {
          // 通过可逆的 remove_node + update_props 清空旧楼层并更新标题背景，使整页 AI 重生同样支持一键 Ctrl+Z 恢复旧稿！
          const root = state.schema.nodes[state.schema.rootId];
          if (!root) return false;
          const existingChildren = [...root.childrenIds];
          for (let i = existingChildren.length - 1; i >= 0; i--) {
            state.removeNode(existingChildren[i]!);
          }
          const nextRootProps: Record<string, unknown> = { title: command.title };
          if (command.backgroundColor) {
            nextRootProps.backgroundColor = command.backgroundColor;
          }
          return get().updateNodeProps(state.schema.rootId, nextRootProps, {
            coalesceWindowMs: 0,
            source: 'ai',
          });
        }
        case 'add_node':
          return state.addNode(command.parentId, command.node, command.index);
        case 'update_props':
          return state.updateNodeProps(command.nodeId, command.props, {
            coalesceWindowMs: 0,
            source: 'ai',
          });
        case 'move_node':
          return state.moveNode(command.nodeId, command.toParentId, command.toIndex);
        case 'remove_node':
          return state.removeNode(command.nodeId);
      }
    },

    addNode: (parentId, node, index) => {
      const parent = get().schema.nodes[parentId];
      if (!parent || !isContainerNodeType(parent.type)) return false;
      if (get().schema.nodes[node.id]) return false;
      const targetIndex = index ?? parent.childrenIds.length;
      return get().dispatchPatch({
        op: 'add_node',
        parentId,
        index: targetIndex,
        node: {
          ...node,
          parentId,
          childrenIds: isContainerNodeType(node.type) ? node.childrenIds : [],
        } as ComponentNode,
      });
    },

    removeNode: (nodeId) => {
      const state = get();
      if (nodeId === state.schema.rootId) return false;

      const target = state.schema.nodes[nodeId];
      if (!target || !target.parentId) return false;

      const parent = state.schema.nodes[target.parentId];
      if (!parent) return false;

      const index = parent.childrenIds.indexOf(nodeId);
      if (index === -1) return false;

      const removedSubtree = collectSubtree(state.schema.nodes, nodeId);
      if (state.selectedNodeId && removedSubtree[state.selectedNodeId]) {
        set({ selectedNodeId: null });
      }

      return state.dispatchPatch({
        op: 'remove_node',
        parentId: parent.id,
        index,
        nodeId,
        removedSubtree,
      });
    },

    updateNodeProps: (nodeId, partialProps, options) => {
      const target = get().schema.nodes[nodeId];
      if (!target) return false;

      const prevProps: Record<string, unknown> = {};
      const currentProps = target.props as Record<string, unknown>;
      for (const key of Object.keys(partialProps)) {
        prevProps[key] = currentProps[key];
      }

      const source = options?.source ?? (get().activeTransaction?.source ?? 'user');
      const nextPayload =
        source === 'user' && target.origin === 'ai'
          ? { ...partialProps, __markAiEdited: true }
          : partialProps;

      return get().dispatchPatch(
        {
          op: 'update_props',
          nodeId,
          prevProps,
          nextProps: nextPayload,
        },
        options,
      );
    },

    moveNode: (nodeId, toParentId, toIndex) => {
      const state = get();
      if (!canMoveNode(state.schema, nodeId, toParentId)) return false;

      const target = state.schema.nodes[nodeId]!;
      const fromParent = state.schema.nodes[target.parentId!]!;
      const fromIndex = fromParent.childrenIds.indexOf(nodeId);
      if (fromIndex === -1) return false;

      return state.dispatchPatch({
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
      if (state.activeTransaction) {
        state.abortTransaction();
        return;
      }
      if (state.undoStack.length === 0) return;

      const entry = state.undoStack[state.undoStack.length - 1]!;
      let cursorSchema = state.schema;
      const stepNotifications: Array<{ patch: SchemaPatch; schema: PageData }> = [];

      // 逆序回放事务组内的每一条逆向 Patch
      for (let i = entry.patches.length - 1; i >= 0; i--) {
        const inverse = invertPatch(entry.patches[i]!);
        cursorSchema = applyPatch(cursorSchema, inverse);
        stepNotifications.push({ patch: inverse, schema: cursorSchema });
      }

      const nextSelected =
        state.selectedNodeId && cursorSchema.nodes[state.selectedNodeId]
          ? state.selectedNodeId
          : null;

      set({
        schema: cursorSchema,
        selectedNodeId: nextSelected,
        undoStack: state.undoStack.slice(0, -1),
        redoStack: [...state.redoStack, entry],
        copilotStats:
          entry.source === 'ai'
            ? {
                ...state.copilotStats,
                aiTransactionsUndone: state.copilotStats.aiTransactionsUndone + 1,
              }
            : state.copilotStats,
      });

      for (const item of stepNotifications) {
        notifyPatch(item.patch, item.schema);
      }
    },

    redo: () => {
      const state = get();
      if (state.activeTransaction || state.redoStack.length === 0) return;

      const entry = state.redoStack[state.redoStack.length - 1]!;
      let cursorSchema = state.schema;
      const stepNotifications: Array<{ patch: SchemaPatch; schema: PageData }> = [];

      for (const patch of entry.patches) {
        cursorSchema = applyPatch(cursorSchema, patch);
        stepNotifications.push({ patch, schema: cursorSchema });
      }

      set({
        schema: cursorSchema,
        undoStack: [...state.undoStack, entry],
        redoStack: state.redoStack.slice(0, -1),
      });

      for (const item of stepNotifications) {
        notifyPatch(item.patch, item.schema);
      }
    },
  }));
}

export const editorStore = createEditorStore();

export function useEditorStore<TSlice>(selector: (state: EditorStoreState) => TSlice): TSlice {
  return useStore(editorStore, selector);
}
