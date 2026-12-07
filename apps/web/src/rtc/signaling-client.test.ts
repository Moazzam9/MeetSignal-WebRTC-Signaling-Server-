import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SignalingClient } from './signaling-client';

type EventHandler = (...args: unknown[]) => void;

const capturedCalls: Array<{
  url: string;
  options: { auth?: unknown };
  socket: FakeSocket;
}> = [];

class FakeSocket {
  connected = false;
  recovered = false;
  readonly emitted: Array<{ event: string; payload: unknown }> = [];
  private readonly handlers = new Map<string, EventHandler[]>();
  readonly io = {
    engine: {
      close: vi.fn(),
    },
    on: vi.fn((event: string, cb: EventHandler) => {
      const list = this.handlers.get(`io:${event}`) ?? [];
      list.push(cb);
      this.handlers.set(`io:${event}`, list);
    }),
    removeAllListeners: vi.fn(),
  };

  on(event: string, cb: EventHandler): void {
    const list = this.handlers.get(event) ?? [];
    list.push(cb);
    this.handlers.set(event, list);
  }

  off(event: string, cb: EventHandler): void {
    const list = this.handlers.get(event) ?? [];
    this.handlers.set(
      event,
      list.filter((fn) => fn !== cb),
    );
  }

  removeAllListeners(): void {
    this.handlers.clear();
  }

  disconnect(): void {
    this.connected = false;
  }

  emitWithAck(event: string, payload: unknown): Promise<unknown> {
    this.emitted.push({ event, payload });
    return Promise.resolve(undefined);
  }

  close(): void {
    this.connected = false;
  }

  trigger(event: string, ...args: unknown[]): void {
    for (const cb of [...(this.handlers.get(event) ?? [])]) {
      cb(...args);
    }
  }
}

vi.mock('socket.io-client', () => ({
  io: vi.fn((url: string, options: { auth?: unknown }) => {
    const socket = new FakeSocket();
    capturedCalls.push({ url, options, socket });
    return socket;
  }),
}));

describe('SignalingClient reconnect authentication', () => {
  beforeEach(() => {
    capturedCalls.length = 0;
  });

  it('uses an auth callback that fetches a fresh access token on reconnect', async () => {
    const refreshToken = vi.fn().mockResolvedValue('fresh-jwt-2');
    const client = new SignalingClient();

    const connectPromise = client.connect(
      {
        token: 'initial-jwt-1',
        refreshToken,
      },
      {},
    );

    expect(capturedCalls).toHaveLength(1);
    const call = capturedCalls[0];
    if (!call) {
      throw new Error('Expected io() call to be captured');
    }
    expect(typeof call.options.auth).toBe('function');

    const authFn = call.options.auth as (cb: (payload: Record<string, unknown>) => void) => void;
    const initialAuthCb = vi.fn();
    authFn(initialAuthCb);
    expect(initialAuthCb).toHaveBeenCalledWith({ token: 'initial-jwt-1' });
    expect(refreshToken).not.toHaveBeenCalled();

    call.socket.connected = true;
    call.socket.trigger('connect');
    await connectPromise;

    const reconnectAuthCb = vi.fn();
    authFn(reconnectAuthCb);
    await vi.waitFor(() => {
      expect(refreshToken).toHaveBeenCalledTimes(1);
      expect(reconnectAuthCb).toHaveBeenCalledWith({ token: 'fresh-jwt-2' });
    });

    client.disconnect();
  });

  it('closes the underlying Engine.IO transport on browser offline so reconnection triggers promptly', async () => {
    const client = new SignalingClient();
    const onReconnecting = vi.fn();

    const connectPromise = client.connect({ token: 'jwt-1' }, { onReconnecting });
    const call = capturedCalls[0];
    if (!call) {
      throw new Error('Expected io() call to be captured');
    }
    call.socket.connected = true;
    call.socket.trigger('connect');
    await connectPromise;

    client.handleBrowserOffline();
    expect(call.socket.io.engine.close).toHaveBeenCalledTimes(1);

    call.socket.connected = false;
    call.socket.trigger('disconnect', 'transport close');
    expect(onReconnecting).toHaveBeenCalledWith(1);

    client.disconnect();
  });
});

describe('SignalingClient moderation events', () => {
  beforeEach(() => {
    capturedCalls.length = 0;
  });

  it('emits the versioned set-role payload and dispatches role-changed', async () => {
    const client = new SignalingClient();
    const onRoleChanged = vi.fn();

    const connectPromise = client.connect({ token: 'jwt-1' }, { onRoleChanged });
    const call = capturedCalls[0];
    if (!call) {
      throw new Error('Expected io() call to be captured');
    }
    call.socket.connected = true;
    call.socket.trigger('connect');
    await connectPromise;

    await client.setRole('room-a', 'peer-2', 'MODERATOR');
    expect(call.socket.emitted).toEqual([
      {
        event: 'set-role',
        payload: {
          v: 1,
          roomSlug: 'room-a',
          targetPeerId: 'peer-2',
          role: 'MODERATOR',
        },
      },
    ]);

    call.socket.trigger('role-changed', {
      v: 1,
      roomSlug: 'room-a',
      peerId: 'peer-2',
      role: 'MODERATOR',
      byPeerId: 'peer-1',
    });
    expect(onRoleChanged).toHaveBeenCalledWith(
      expect.objectContaining({ peerId: 'peer-2', role: 'MODERATOR', byPeerId: 'peer-1' }),
    );

    client.disconnect();
  });
});
