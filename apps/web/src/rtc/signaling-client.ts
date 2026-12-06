import { io, type Socket } from 'socket.io-client';
import {
  SIGNALING_PROTOCOL_VERSION,
  type AnswerEventPayload,
  type IceCandidateEventPayload,
  type IceCandidateInitPayload,
  type JoinAckPayload,
  type KickEventPayload,
  type LockEventPayload,
  type MuteStateEventPayload,
  type OfferEventPayload,
  type PeerJoinedEventPayload,
  type PeerLeftEventPayload,
  type SignalingErrorEventPayload,
} from '@meetsignal/shared';
import { webEnv } from '../config/env';

export type SignalingHandshakeAuth = { token: string } | { inviteToken: string; guestName: string };

export interface SignalingHandlers {
  onPeerJoined?: (payload: PeerJoinedEventPayload) => void;
  onPeerLeft?: (payload: PeerLeftEventPayload) => void;
  onOffer?: (payload: OfferEventPayload) => void;
  onAnswer?: (payload: AnswerEventPayload) => void;
  onIceCandidate?: (payload: IceCandidateEventPayload) => void;
  onMuteState?: (payload: MuteStateEventPayload) => void;
  onLock?: (payload: LockEventPayload) => void;
  onKick?: (payload: KickEventPayload) => void;
  onError?: (payload: SignalingErrorEventPayload) => void;
  onDisconnect?: (reason: string) => void;
}

export class SignalingClient {
  private socket: Socket | null = null;

  connect(auth: SignalingHandshakeAuth, handlers: SignalingHandlers): Promise<void> {
    this.disconnect();

    return new Promise<void>((resolve, reject) => {
      const socket = io(webEnv.VITE_API_URL, {
        auth,
        transports: ['websocket', 'polling'],
        reconnection: false,
      });

      this.socket = socket;

      const onConnect = () => {
        socket.off('connect_error', onConnectError);
        resolve();
      };

      const onConnectError = (err: Error) => {
        socket.off('connect', onConnect);
        socket.close();
        if (this.socket === socket) {
          this.socket = null;
        }
        reject(err);
      };

      socket.once('connect', onConnect);
      socket.once('connect_error', onConnectError);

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
      socket.on('mute-state', (payload: MuteStateEventPayload) => {
        handlers.onMuteState?.(payload);
      });
      socket.on('lock', (payload: LockEventPayload) => {
        handlers.onLock?.(payload);
      });
      socket.on('kick', (payload: KickEventPayload) => {
        handlers.onKick?.(payload);
      });
      socket.on('error', (payload: SignalingErrorEventPayload) => {
        handlers.onError?.(payload);
      });
      socket.on('disconnect', (reason: string) => {
        handlers.onDisconnect?.(reason);
      });
    });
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

  async leaveRoom(roomSlug: string): Promise<void> {
    if (!this.socket?.connected) return;
    await this.socket.emitWithAck('leave', {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
    });
  }

  disconnect(): void {
    if (this.socket) {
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
