import { describe, expect, it } from 'vitest';
import { CanvasRpcBridge, type PostMessageWindowLike } from '../canvas-rpc.js';

function createMockWindowPair(origin = 'http://localhost:5173') {
  const listenersA = new Set<(event: MessageEvent) => void>();
  const listenersB = new Set<(event: MessageEvent) => void>();

  const winA: PostMessageWindowLike = {
    postMessage(data, targetOrigin) {
      if (targetOrigin !== origin) return;
      const evt = { data, origin, source: winB } as unknown as MessageEvent;
      // Wait: source of message sent BY winA.postMessage (meaning someone sent TO winA) is sender!
      for (const fn of listenersA) fn(evt);
    },
    addEventListener(_type, fn) {
      listenersA.add(fn);
    },
    removeEventListener(_type, fn) {
      listenersA.delete(fn);
    },
  };

  const winB: PostMessageWindowLike = {
    postMessage(data, targetOrigin) {
      if (targetOrigin !== origin) return;
      const evt = { data, origin, source: winA } as unknown as MessageEvent;
      for (const fn of listenersB) fn(evt);
    },
    addEventListener(_type, fn) {
      listenersB.add(fn);
    },
    removeEventListener(_type, fn) {
      listenersB.delete(fn);
    },
  };

  return { winA, winB, listenersA };
}

describe('@flash/editor-studio CanvasRpcBridge', () => {
  it('resolves Promise-based request/response across windows and rejects spoofed origins', async () => {
    const origin = 'http://localhost:5173';
    const { winA, winB, listenersA } = createMockWindowPair(origin);

    const hostBridge = new CanvasRpcBridge({
      selfWindow: winA,
      getPeerWindow: () => winB,
      expectedOrigin: origin,
    });

    const iframeBridge = new CanvasRpcBridge({
      selfWindow: winB,
      getPeerWindow: () => winA,
      expectedOrigin: origin,
    });

    iframeBridge.onRequest<{ x: number }, { doubled: number }>('DOUBLE', ({ x }) => ({
      doubled: x * 2,
    }));

    const res = await hostBridge.request<{ doubled: number }>('DOUBLE', { x: 21 });
    expect(res.doubled).toBe(42);

    // Spoofed origin attack must be silently dropped
    let spoofTriggered = false;
    hostBridge.onEvent('HACK', () => {
      spoofTriggered = true;
    });

    for (const fn of listenersA) {
      fn({
        origin: 'https://evil.example.com',
        source: winB,
        data: {
          namespace: 'FLASH_CANVAS_RPC_V1',
          kind: 'event',
          id: 'spoof_1',
          action: 'HACK',
        },
      } as unknown as MessageEvent);
    }
    expect(spoofTriggered).toBe(false);

    hostBridge.destroy();
    iframeBridge.destroy();
  });
});
