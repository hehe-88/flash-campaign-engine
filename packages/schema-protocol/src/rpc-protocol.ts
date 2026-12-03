import type { ComponentNode, NodeId } from './materials.js';
import type { PageData } from './page-schema.js';

/**
 * 跨窗口 postMessage 协议专属命名空间魔数
 * 用于隔离 Chrome 插件（React DevTools / 钱包插件 / 翻译插件）及 Vite HMR 广播的野生 message 事件
 */
export const FLASH_CANVAS_RPC_NAMESPACE = 'FLASH_CANVAS_RPC_V1' as const;

/**
 * 增量状态变更指令（用于编辑器 <-> iframe 沙箱实时同步及 Week 2 逆向 Patch 撤销重做栈）
 *
 * - add_node: 向指定父节点的指定下标插入新节点
 * - remove_node: 删除指定节点及其子树快照
 * - update_props: 局部更新指定节点的 props 或 style
 * - move_node: 跨容器或同容器调整节点位置
 */
export type SchemaPatch =
  | {
    op: 'add_node';
    parentId: NodeId;
    index: number;
    node: ComponentNode;
    /** 当通过 Undo 恢复一整棵被删容器子树时，携带包含后代节点的完整字典 */
    subtree?: Record<NodeId, ComponentNode>;
  }
  | {
    op: 'remove_node';
    parentId: NodeId;
    index: number;
    nodeId: NodeId;
    /** 保存被删节点及其全部后代快照，以便 Undo 时 O(1) 原样恢复整棵子树 */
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

export type CanvasRpcKind = 'request' | 'response' | 'event';

/**
 * 宿主编辑器与 iframe 画布通信的标准信封结构
 */
export interface CanvasRpcEnvelope<TPayload = unknown> {
  namespace: typeof FLASH_CANVAS_RPC_NAMESPACE;
  kind: CanvasRpcKind;
  /** 请求/响应配对唯一流水号（event 单向通知时同样携带消息 ID 便于追踪） */
  id: string;
  /** 方法或事件名，如 'INIT_SCHEMA' | 'APPLY_PATCH' | 'SELECT_NODE' | 'SYNC_RECT' */
  action: string;
  payload?: TPayload;
  error?: {
    code: string;
    message: string;
  };
}

export interface BoundingRectPayload {
  nodeId: NodeId;
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface InitSchemaPayload {
  schema: PageData;
  selectedNodeId: NodeId | null;
}

/**
 * ✍️ TODO (Task 1.3)：实现零异常的跨窗口消息信封运行时类型守卫（Type Guard）
 *
 * 背景：浏览器 `window.addEventListener('message', (e) => ...)` 的 `e.data` 是完全不可信的 `unknown` 类型，
 * 可能是 `null`、`undefined`、字符串（如第三方 SDK 拼接串）、数组，或 React DevTools 发来的普通对象。
 *
 * 校验要求（严禁对任意奇葩输入抛出 TypeError）：
 * 1. `payload` 必须是非 `null` 且非数组的普通对象（`typeof payload === 'object'`）；
 * 2. `namespace` 必须严格等于 `FLASH_CANVAS_RPC_NAMESPACE`；
 * 3. `kind` 必须是 `'request' | 'response' | 'event'` 之一；
 * 4. `id` 和 `action` 都必须是非空字符串（`typeof x === 'string' && x.length > 0`）。
 */
export function isCanvasRpcEnvelope(payload: unknown): payload is CanvasRpcEnvelope {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return false
  }

  const obj = payload as Record<string, unknown>

  if (obj.namespace !== FLASH_CANVAS_RPC_NAMESPACE) return false

  if (typeof obj.kind !== 'string' || (obj.kind !== 'request' && obj.kind !== 'response' && obj.kind !== 'event')) return false

  if (typeof obj.id !== 'string' || obj.id.length <= 0) return false
  if (typeof obj.action !== 'string' || obj.action.length <= 0) return false

  return true
}
