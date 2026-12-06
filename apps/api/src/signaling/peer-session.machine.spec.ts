import { InvalidSessionTransitionError, PeerSessionMachine } from './peer-session.machine';

describe('PeerSessionMachine', () => {
  const baseInit = {
    peerId: 'peer_1234',
    participantKey: 'user:u1',
    roomSlug: 'standup-room',
    socketId: 'sock-1',
    displayName: 'Alice',
    role: 'HOST' as const,
    guest: false,
    nowMs: 1000,
  };

  it('transitions connecting -> connected -> reconnecting -> connected -> closed', () => {
    const machine = new PeerSessionMachine(baseInit);
    expect(machine.state).toBe('connecting');

    machine.markConnected('sock-1', 1100);
    expect(machine.state).toBe('connected');
    expect(machine.socketId).toBe('sock-1');

    machine.markReconnecting(5000, 1200);
    expect(machine.state).toBe('reconnecting');
    expect(machine.reconnectDeadlineAtMs).toBe(6200);
    expect(machine.isExpired(60000, 6199)).toBe(false);
    expect(machine.isExpired(60000, 6200)).toBe(true);

    machine.markConnected('sock-2', 2000);
    expect(machine.state).toBe('connected');
    expect(machine.socketId).toBe('sock-2');
    expect(machine.reconnectDeadlineAtMs).toBeNull();

    machine.markClosed();
    expect(machine.state).toBe('closed');
  });

  it('rejects invalid transitions from connecting to reconnecting and from closed', () => {
    const machine = new PeerSessionMachine(baseInit);
    expect(() => {
      machine.markReconnecting(1000);
    }).toThrow(InvalidSessionTransitionError);

    machine.markClosed();
    expect(() => {
      machine.markConnected('sock-3');
    }).toThrow(InvalidSessionTransitionError);
    expect(() => {
      machine.touch();
    }).toThrow(InvalidSessionTransitionError);
  });

  it('supports duplicate-tab socket replacement and mute state tracking', () => {
    const machine = new PeerSessionMachine(baseInit);
    machine.markConnected('sock-1', 1000);

    const prevSocket = machine.replaceSocket('sock-new', 1500);
    expect(prevSocket).toBe('sock-1');
    expect(machine.socketId).toBe('sock-new');
    expect(machine.state).toBe('connected');

    machine.setMuteState(true, false, 1600);
    expect(machine.toPeerInfo()).toEqual({
      peerId: 'peer_1234',
      displayName: 'Alice',
      role: 'HOST',
      guest: false,
      audioMuted: true,
      videoMuted: false,
      state: 'connected',
    });
  });

  it('detects idle expiration when connected past sessionTtlMs', () => {
    const machine = new PeerSessionMachine(baseInit);
    machine.markConnected('sock-1', 1000);
    expect(machine.isExpired(5000, 5999)).toBe(false);
    expect(machine.isExpired(5000, 6000)).toBe(true);
  });
});
