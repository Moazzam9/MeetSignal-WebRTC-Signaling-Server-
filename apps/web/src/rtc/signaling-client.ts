import { io, type Socket } from 'socket.io-client';
import {
  SIGNALING_PROTOCOL_VERSION,
  type AdmittedEventPayload,
  type AnswerEventPayload,
  type AssignableRoomRole,
  type ChatEventPayload,
  type ChatHistoryAckPayload,
  type ChatHistoryMessage,
  type DeniedEventPayload,
  type IceCandidateEventPayload,
  type IceCandidateInitPayload,
  type JoinAckPayload,
  type KickEventPayload,
  type LockEventPayload,
  type MuteRequestEventPayload,
  type MuteResponseEventPayload,
  type MuteStateEventPayload,
  type OfferEventPayload,
  type PeerJoinedEventPayload,
  type PeerLeftEventPayload,
  type PermissionsChangedEventPayload,
  type RaiseHandUpdatePayload,
  type RoleChangedEventPayload,
  type RoomClosedEventPayload,
  type RoomPermission,
  type ScreenShareEventPayload,
  type SignalingErrorEventPayload,
  type WaitingUpdatedEventPayload,
} from '@meetsignal/shared';
import { webEnv } from '../config/env';

export type SignalingHandshakeAuth =
  | { token: string; refreshToken?: () => Promise<string> }
  | { inviteToken: string; guestName: string };

export interface SignalingHandlers {
  onPeerJoined?: (payload: PeerJoinedEventPayload) => void;
  onPeerLeft?: (payload: PeerLeftEventPayload) => void;
  onOffer?: (payload: OfferEventPayload) => void;
  onAnswer?: (payload: AnswerEventPayload) => void;
  onIceCandidate?: (payload: IceCandidateEventPayload) => void;
  onChat?: (payload: ChatEventPayload) => void;
  onMuteState?: (payload: MuteStateEventPayload) => void;
  onLock?: (payload: LockEventPayload) => void;
  onKick?: (payload: KickEventPayload) => void;
  onRoomClosed?: (payload: RoomClosedEventPayload) => void;
  onWaitingUpdated?: (payload: WaitingUpdatedEventPayload) => void;
  onAdmitted?: (payload: AdmittedEventPayload) => void;
  onDenied?: (payload: DeniedEventPayload) => void;
  onRoleChanged?: (payload: RoleChangedEventPayload) => void;
  onMuteRequest?: (payload: MuteRequestEventPayload) => void;
  onMuteResponse?: (payload: MuteResponseEventPayload) => void;
  onPermissionsChanged?: (payload: PermissionsChangedEventPayload) => void;
  onScreenShare?: (payload: ScreenShareEventPayload) => void;
  onRaiseHand?: (payload: RaiseHandUpdatePayload) => void;
  onError?: (payload: SignalingErrorEventPayload) => void;
  onDisconnect?: (reason: string) => void;
  onReconnecting?: (attempt: number) => void;
  onReconnected?: (recovered: boolean) => void;
  onReconnectFailed?: () => void;
}

export class SignalingClient {
  private socket: Socket | null = null;
  private intentionalDisconnect = false;
  private hasConnectedOnce = false;

  connect(auth: SignalingHandshakeAuth, handlers: SignalingHandlers): Promise<void> {
    this.disconnect();
    this.intentionalDisconnect = false;
    this.hasConnectedOnce = false;

    return new Promise<void>((resolve, reject) => {
      let activeToken = 'token' in auth ? auth.token : '';
      const socket = io(webEnv.VITE_API_URL, {
        auth: (cb) => {
          if (!('token' in auth)) {
            cb(auth);
            return;
          }
          if (!this.hasConnectedOnce || typeof auth.refreshToken !== 'function') {
            cb({ token: activeToken });
            return;
          }
          void auth
            .refreshToken()
            .then((freshToken) => {
              if (freshToken) {
                activeToken = freshToken;
              }
              cb({ token: activeToken });
            })
            .catch(() => {
              cb({ token: activeToken });
            });
        },
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: 8,
        reconnectionDelay: 500,
        reconnectionDelayMax: 4000,
        timeout: 10000,
      });

      this.socket = socket;

      const onInitialConnectError = (err: Error) => {
        if (!this.hasConnectedOnce) {
          socket.off('connect', onConnect);
          socket.close();
          if (this.socket === socket) {
            this.socket = null;
          }
          reject(err);
        }
      };

      const onConnect = () => {
        if (!this.hasConnectedOnce) {
          this.hasConnectedOnce = true;
          socket.off('connect_error', onInitialConnectError);
          resolve();
          return;
        }
        handlers.onReconnected?.(socket.recovered);
      };

      socket.on('connect', onConnect);
      socket.on('connect_error', onInitialConnectError);

      socket.io.on('reconnect_attempt', (attempt: number) => {
        if (!this.intentionalDisconnect) {
          handlers.onReconnecting?.(attempt);
        }
      });

      socket.io.on('reconnect_failed', () => {
        if (!this.intentionalDisconnect) {
          handlers.onReconnectFailed?.();
        }
      });

      socket.on('peer-joined', (payload: PeerJoinedEventPayload) => {
        handlers.onPeerJoined?.(payload);
      });
      socket.on('peer-left', (payload: PeerLeftEventPayload) => {
        handlers.onPeerLeft?.(payload);
      });
      socket.on('offer', (payload: OfferEventPayload) => {
        handlers.onOffer?.(payload);
      });
      socket.on('answer', (payload: AnswerEventPayload) => {
        handlers.onAnswer?.(payload);
      });
      socket.on('ice-candidate', (payload: IceCandidateEventPayload) => {
        handlers.onIceCandidate?.(payload);
      });
      socket.on('chat', (payload: ChatEventPayload) => {
        handlers.onChat?.(payload);
      });
      socket.on('mute-state', (payload: MuteStateEventPayload) => {
        handlers.onMuteState?.(payload);
      });
      socket.on('lock', (payload: LockEventPayload) => {
        handlers.onLock?.(payload);
      });
      socket.on('kick', (payload: KickEventPayload) => {
        this.intentionalDisconnect = true;
        handlers.onKick?.(payload);
      });
      socket.on('room-closed', (payload: RoomClosedEventPayload) => {
        this.intentionalDisconnect = true;
        handlers.onRoomClosed?.(payload);
      });
      socket.on('waiting-updated', (payload: WaitingUpdatedEventPayload) => {
        handlers.onWaitingUpdated?.(payload);
      });
      socket.on('admitted', (payload: AdmittedEventPayload) => {
        handlers.onAdmitted?.(payload);
      });
      socket.on('denied', (payload: DeniedEventPayload) => {
        this.intentionalDisconnect = true;
        handlers.onDenied?.(payload);
      });
      socket.on('role-changed', (payload: RoleChangedEventPayload) => {
        handlers.onRoleChanged?.(payload);
      });
      socket.on('mute-request', (payload: MuteRequestEventPayload) => {
        handlers.onMuteRequest?.(payload);
      });
      socket.on('mute-response', (payload: MuteResponseEventPayload) => {
        handlers.onMuteResponse?.(payload);
      });
      socket.on('permissions-changed', (payload: PermissionsChangedEventPayload) => {
        handlers.onPermissionsChanged?.(payload);
      });
      socket.on('screen-share', (payload: ScreenShareEventPayload) => {
        handlers.onScreenShare?.(payload);
      });
      socket.on('raise-hand', (payload: RaiseHandUpdatePayload) => {
        handlers.onRaiseHand?.(payload);
      });
      socket.on('error', (payload: SignalingErrorEventPayload) => {
        if (payload.code === 'DUPLICATE_SESSION') {
          this.intentionalDisconnect = true;
        }
        handlers.onError?.(payload);
      });
      socket.on('disconnect', (reason: string) => {
        if (this.intentionalDisconnect) {
          return;
        }
        if (reason === 'io client disconnect') {
          return;
        }
        handlers.onDisconnect?.(reason);
        handlers.onReconnecting?.(1);
        if (reason === 'io server disconnect') {
          socket.connect();
        }
      });
    });
  }

  isConnected(): boolean {
    return this.socket?.connected ?? false;
  }

  reconnectNow(): void {
    if (this.socket && !this.socket.connected) {
      this.intentionalDisconnect = false;
      this.socket.connect();
    }
  }

  handleBrowserOffline(): void {
    if (!this.socket || this.intentionalDisconnect) {
      return;
    }
    if (this.socket.connected) {
      const manager = this.socket.io as unknown as { engine?: { close?: () => void } };
      if (manager.engine && typeof manager.engine.close === 'function') {
        manager.engine.close();
      } else {
        this.socket.close();
      }
    }
  }

  async joinRoom(roomSlug: string, passcode?: string): Promise<JoinAckPayload> {
    const socket = this.requireSocket();
    const response = (await socket.emitWithAck('join', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      ...(passcode ? { passcode } : {}),
    })) as JoinAckPayload;
    return response;
  }

  sendOffer(roomSlug: string, targetPeerId: string, sdp: string): void {
    const socket = this.requireSocket();
    socket.emit('offer', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      targetPeerId,
      sdp: { type: 'offer', sdp },
    });
  }

  sendAnswer(roomSlug: string, targetPeerId: string, sdp: string): void {
    const socket = this.requireSocket();
    socket.emit('answer', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      targetPeerId,
      sdp: { type: 'answer', sdp },
    });
  }

  sendIceCandidate(
    roomSlug: string,
    targetPeerId: string,
    candidate: IceCandidateInitPayload,
  ): void {
    const socket = this.requireSocket();
    socket.emit('ice-candidate', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      targetPeerId,
      candidate,
    });
  }

  sendMuteState(roomSlug: string, audioMuted: boolean, videoMuted: boolean): void {
    const socket = this.requireSocket();
    socket.emit('mute-state', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      audioMuted,
      videoMuted,
    });
  }

  sendChat(roomSlug: string, message: string, id?: string): void {
    const socket = this.requireSocket();
    socket.emit('chat', {
      v: SIGNALING_PROTOCOL_VERSION,
      ...(id ? { id } : {}),
      roomSlug,
      message,
    });
  }

  async fetchChatHistory(roomSlug: string): Promise<ChatHistoryMessage[]> {
    const socket = this.requireSocket();
    const res = (await socket.emitWithAck('chat-history', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
    })) as ChatHistoryAckPayload;
    if (!res.ok) {
      throw new Error(res.error?.message ?? 'Unable to fetch room chat history');
    }
    return res.messages ?? [];
  }

  async setRoomLock(roomSlug: string, locked: boolean): Promise<void> {
    const socket = this.requireSocket();
    await socket.emitWithAck('lock', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      locked,
    });
  }

  async kickPeer(roomSlug: string, targetPeerId: string, reason?: string): Promise<void> {
    const socket = this.requireSocket();
    await socket.emitWithAck('kick', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      targetPeerId,
      ...(reason ? { reason } : {}),
    });
  }

  async admitPeer(roomSlug: string, targetPeerId: string): Promise<void> {
    const socket = this.requireSocket();
    await socket.emitWithAck('admit', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      targetPeerId,
    });
  }

  async denyPeer(roomSlug: string, targetPeerId: string, reason?: string): Promise<void> {
    const socket = this.requireSocket();
    await socket.emitWithAck('deny', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      targetPeerId,
      ...(reason ? { reason } : {}),
    });
  }

  async admitAll(roomSlug: string): Promise<void> {
    const socket = this.requireSocket();
    await socket.emitWithAck('admit-all', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
    });
  }

  async setWaitingRoom(roomSlug: string, enabled: boolean): Promise<void> {
    const socket = this.requireSocket();
    await socket.emitWithAck('set-waiting-room', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      enabled,
    });
  }

  async setRole(roomSlug: string, targetPeerId: string, role: AssignableRoomRole): Promise<void> {
    const socket = this.requireSocket();
    await socket.emitWithAck('set-role', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      targetPeerId,
      role,
    });
  }

  async requestMute(roomSlug: string, targetPeerId: string): Promise<void> {
    const socket = this.requireSocket();
    await socket.emitWithAck('mute-request', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      targetPeerId,
    });
  }

  async respondToMute(roomSlug: string, accepted: boolean): Promise<void> {
    const socket = this.requireSocket();
    await socket.emitWithAck('mute-response', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      accepted,
    });
  }

  async setPermissions(
    roomSlug: string,
    chat: RoomPermission,
    screenShare: RoomPermission,
  ): Promise<void> {
    const socket = this.requireSocket();
    await socket.emitWithAck('set-permissions', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      chat,
      screenShare,
    });
  }

  reportScreenShare(roomSlug: string, sharing: boolean): void {
    const socket = this.requireSocket();
    socket.emit('screen-share', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      sharing,
    });
  }

  sendRaiseHand(roomSlug: string, raised: boolean): void {
    const socket = this.requireSocket();
    socket.emit('raise-hand', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      raised,
    });
  }

  async leaveRoom(roomSlug: string): Promise<void> {
    if (!this.socket?.connected) return;
    this.intentionalDisconnect = true;
    await this.socket.emitWithAck('leave', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
    });
  }

  disconnect(): void {
    this.intentionalDisconnect = true;
    if (this.socket) {
      this.socket.io.removeAllListeners();
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
  }

  private requireSocket(): Socket {
    if (!this.socket?.connected) {
      throw new Error('Signaling socket is not connected');
    }
    return this.socket;
  }
}
