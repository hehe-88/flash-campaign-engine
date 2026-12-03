import {
  type CanvasRpcEnvelope,
  FLASH_CANVAS_RPC_NAMESPACE,
  isCanvasRpcEnvelope,
} from '@flash/schema-protocol';

export interface PostMessageWindowLike {
  postMessage: (message: unknown, targetOrigin: string) => void;
  addEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void;
  removeEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void;
}

export interface CanvasRpcBridgeOptions {
  /** 当前窗口（监听 message 事件） */
  selfWindow: PostMessageWindowLike;
  /** 动态获取对端窗口引用（宿主侧传 () => iframeRef.current?.contentWindow，沙箱侧传 () => window.parent） */
  getPeerWindow: () => { postMessage: (message: unknown, targetOrigin: string) => void } | null | undefined;
  /** 严格校验对端同源 Origin（严禁使用 '*' 裸奔） */
  expectedOrigin: string;
  defaultTimeoutMs?: number;
}

type RequestHandler = (payload: unknown) => unknown | Promise<unknown>;
type EventHandler = (payload: unknown) => void;

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * 跨窗口 postMessage Promise 化双向 RPC 通信桥（核心壁垒模块 1.3）：
 * 1. 三重安全校验：校验浏览器不可伪造的 `event.origin` + `event.source === peerWindow` + `isCanvasRpcEnvelope(event.data)`；
 * 2. 请求-响应流水号配对：支持 `await bridge.request('PING', payload)` 异步调用并内置超时回收，防止闭包与 Map 内存泄漏；
 * 3. 单向高频事件通道：支持 `bridge.emit('SYNC_RECT', rect)` 实现 60fps 选中包围盒跟随滚动。
 */
export class CanvasRpcBridge {
  private readonly selfWindow: PostMessageWindowLike;
  private readonly getPeerWindow: CanvasRpcBridgeOptions['getPeerWindow'];
  private readonly expectedOrigin: string;
  private readonly defaultTimeoutMs: number;

  private seq = 0;
  private readonly pendingCalls = new Map<string, PendingCall>();
  private readonly requestHandlers = new Map<string, RequestHandler>();
  private readonly eventHandlers = new Map<string, Set<EventHandler>>();

  private readonly handleMessage = (event: MessageEvent) => {
    // 防线 1：同源白名单校验
    if (event.origin !== this.expectedOrigin) return;

    // 防线 2：发送窗口对象引用校验（拦截其它标签页或野生兄弟 iframe 伪造）
    const peer = this.getPeerWindow();
    if (peer && event.source && event.source !== peer) return;

    // 防线 3：协议命名空间与信封格式守卫（过滤 React DevTools / Vite HMR 噪音）
    if (!isCanvasRpcEnvelope(event.data)) return;

    const envelope = event.data;

    if (envelope.kind === 'response') {
      const pending = this.pendingCalls.get(envelope.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingCalls.delete(envelope.id);

      if (envelope.error) {
        pending.reject(new Error(`[${envelope.error.code}] ${envelope.error.message}`));
      } else {
        pending.resolve(envelope.payload);
      }
      return;
    }

    if (envelope.kind === 'event') {
      const listeners = this.eventHandlers.get(envelope.action);
      if (listeners) {
        for (const fn of listeners) {
          fn(envelope.payload);
        }
      }
      return;
    }

    if (envelope.kind === 'request') {
      const handler = this.requestHandlers.get(envelope.action);
      if (!handler) {
        this.sendEnvelope({
          namespace: FLASH_CANVAS_RPC_NAMESPACE,
          kind: 'response',
          id: envelope.id,
          action: envelope.action,
          error: {
            code: 'METHOD_NOT_FOUND',
            message: `Unregistered RPC action: ${envelope.action}`,
          },
        });
        return;
      }

      Promise.resolve()
        .then(() => handler(envelope.payload))
        .then((result) => {
          this.sendEnvelope({
            namespace: FLASH_CANVAS_RPC_NAMESPACE,
            kind: 'response',
            id: envelope.id,
            action: envelope.action,
            payload: result,
          });
        })
        .catch((err: unknown) => {
          this.sendEnvelope({
            namespace: FLASH_CANVAS_RPC_NAMESPACE,
            kind: 'response',
            id: envelope.id,
            action: envelope.action,
            error: {
              code: 'HANDLER_ERROR',
              message: err instanceof Error ? err.message : String(err),
            },
          });
        });
    }
  };

  constructor(options: CanvasRpcBridgeOptions) {
    this.selfWindow = options.selfWindow;
    this.getPeerWindow = options.getPeerWindow;
    this.expectedOrigin = options.expectedOrigin;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 3000;

    this.selfWindow.addEventListener('message', this.handleMessage);
  }

  private nextId(): string {
    this.seq += 1;
    return `rpc_${Date.now()}_${this.seq}`;
  }

  private sendEnvelope(envelope: CanvasRpcEnvelope): boolean {
    const peer = this.getPeerWindow();
    if (!peer) return false;
    peer.postMessage(envelope, this.expectedOrigin);
    return true;
  }

  public onRequest<TPayload = unknown, TResult = unknown>(
    action: string,
    handler: (payload: TPayload) => TResult | Promise<TResult>,
  ): () => void {
    this.requestHandlers.set(action, handler as RequestHandler);
    return () => {
      this.requestHandlers.delete(action);
    };
  }

  public onEvent<TPayload = unknown>(
    action: string,
    handler: (payload: TPayload) => void,
  ): () => void {
    let set = this.eventHandlers.get(action);
    if (!set) {
      set = new Set();
      this.eventHandlers.set(action, set);
    }
    set.add(handler as EventHandler);
    return () => {
      set?.delete(handler as EventHandler);
    };
  }

  public emit<TPayload = unknown>(action: string, payload?: TPayload): boolean {
    return this.sendEnvelope({
      namespace: FLASH_CANVAS_RPC_NAMESPACE,
      kind: 'event',
      id: this.nextId(),
      action,
      payload,
    });
  }

  public request<TResult = unknown, TPayload = unknown>(
    action: string,
    payload?: TPayload,
    timeoutMs = this.defaultTimeoutMs,
  ): Promise<TResult> {
    const id = this.nextId();

    return new Promise<TResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCalls.delete(id);
        reject(new Error(`Canvas RPC timeout after ${timeoutMs}ms for action "${action}"`));
      }, timeoutMs);

      this.pendingCalls.set(id, {
        resolve: resolve as (val: unknown) => void,
        reject,
        timer,
      });

      const sent = this.sendEnvelope({
        namespace: FLASH_CANVAS_RPC_NAMESPACE,
        kind: 'request',
        id,
        action,
        payload,
      });

      if (!sent) {
        clearTimeout(timer);
        this.pendingCalls.delete(id);
        reject(new Error(`Peer window unavailable for RPC action "${action}"`));
      }
    });
  }

  public destroy(): void {
    this.selfWindow.removeEventListener('message', this.handleMessage);
    for (const pending of this.pendingCalls.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('CanvasRpcBridge destroyed'));
    }
    this.pendingCalls.clear();
    this.requestHandlers.clear();
    this.eventHandlers.clear();
  }
}
