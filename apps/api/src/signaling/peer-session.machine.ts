import type { PeerInfo, PeerSessionState, RoomRole } from '@meetsignal/shared';

const ALLOWED_TRANSITIONS: Record<PeerSessionState, readonly PeerSessionState[]> = {
  connecting: ['connected', 'closed'],
  waiting: ['connected', 'closed'],
  connected: ['reconnecting', 'closed'],
  reconnecting: ['connected', 'closed'],
  closed: [],
};

export interface PeerSessionInit {
  peerId: string;
  participantKey: string;
  roomSlug: string;
  socketId: string;
  displayName: string;
  role: RoomRole;
  guest: boolean;
  nowMs?: number;
}

export class InvalidSessionTransitionError extends Error {
  constructor(from: PeerSessionState, to: PeerSessionState) {
    super(`Invalid peer session state transition from "${from}" to "${to}"`);
    this.name = 'InvalidSessionTransitionError';
  }
}

/**
 * Deterministic finite-state machine governing a single peer's signaling session lifecycle.
 */
export class PeerSessionMachine {
  readonly peerId: string;
  readonly participantKey: string;
  readonly roomSlug: string;
  readonly displayName: string;
  readonly guest: boolean;
  readonly joinedAtMs: number;

  private _socketId: string;
  private _role: RoomRole;
  private _state: PeerSessionState = 'connecting';
  private _audioMuted = false;
  private _videoMuted = false;
  private _lastSeenAtMs: number;
  private _reconnectDeadlineAtMs: number | null = null;

  constructor(init: PeerSessionInit) {
    const now = init.nowMs ?? Date.now();
    this.peerId = init.peerId;
    this.participantKey = init.participantKey;
    this.roomSlug = init.roomSlug;
    this._socketId = init.socketId;
    this.displayName = init.displayName;
    this._role = init.role;
    this.guest = init.guest;
    this.joinedAtMs = now;
    this._lastSeenAtMs = now;
  }

  get state(): PeerSessionState {
    return this._state;
  }

  get role(): RoomRole {
    return this._role;
  }

  get socketId(): string {
    return this._socketId;
  }

  get audioMuted(): boolean {
    return this._audioMuted;
  }

  get videoMuted(): boolean {
    return this._videoMuted;
  }

  get lastSeenAtMs(): number {
    return this._lastSeenAtMs;
  }

  get reconnectDeadlineAtMs(): number | null {
    return this._reconnectDeadlineAtMs;
  }

  canTransitionTo(next: PeerSessionState): boolean {
    return ALLOWED_TRANSITIONS[this._state].includes(next);
  }

  markConnected(socketId?: string, nowMs = Date.now()): void {
    this.transitionTo('connected');
    if (socketId !== undefined) {
      this._socketId = socketId;
    }
    this._reconnectDeadlineAtMs = null;
    this._lastSeenAtMs = nowMs;
  }

  /**
   * Used when a user opens a duplicate tab while already connected,
   * replacing the socket binding while remaining in the connected state.
   */
  replaceSocket(newSocketId: string, nowMs = Date.now()): string {
    if (this._state === 'closed') {
      throw new InvalidSessionTransitionError(this._state, 'connected');
    }
    const previousSocketId = this._socketId;
    this._socketId = newSocketId;
    if (this._state !== 'connected') {
      this.transitionTo('connected');
    }
    this._reconnectDeadlineAtMs = null;
    this._lastSeenAtMs = nowMs;
    return previousSocketId;
  }

  markReconnecting(graceMs: number, nowMs = Date.now()): void {
    this.transitionTo('reconnecting');
    this._reconnectDeadlineAtMs = nowMs + graceMs;
    this._lastSeenAtMs = nowMs;
  }

  markClosed(): void {
    if (this._state === 'closed') {
      return;
    }
    this.transitionTo('closed');
    this._reconnectDeadlineAtMs = null;
  }

  touch(nowMs = Date.now()): void {
    if (this._state === 'closed') {
      throw new InvalidSessionTransitionError('closed', 'connected');
    }
    this._lastSeenAtMs = nowMs;
  }

  setMuteState(audioMuted: boolean, videoMuted: boolean, nowMs = Date.now()): void {
    if (this._state === 'closed') {
      throw new InvalidSessionTransitionError('closed', 'connected');
    }
    this._audioMuted = audioMuted;
    this._videoMuted = videoMuted;
    this._lastSeenAtMs = nowMs;
  }

  setRole(role: RoomRole, nowMs = Date.now()): void {
    if (this._state === 'closed') {
      throw new InvalidSessionTransitionError('closed', 'connected');
    }
    this._role = role;
    this._lastSeenAtMs = nowMs;
  }

  isExpired(sessionTtlMs: number, nowMs = Date.now()): boolean {
    if (this._state === 'reconnecting' && this._reconnectDeadlineAtMs !== null) {
      return nowMs >= this._reconnectDeadlineAtMs;
    }
    if (this._state === 'connected') {
      return nowMs - this._lastSeenAtMs >= sessionTtlMs;
    }
    return false;
  }

  toPeerInfo(): PeerInfo {
    return {
      peerId: this.peerId,
      displayName: this.displayName,
      role: this.role,
      guest: this.guest,
      audioMuted: this._audioMuted,
      videoMuted: this._videoMuted,
      state: this._state,
    };
  }

  private transitionTo(next: PeerSessionState): void {
    if (!this.canTransitionTo(next)) {
      throw new InvalidSessionTransitionError(this._state, next);
    }
    this._state = next;
  }
}
