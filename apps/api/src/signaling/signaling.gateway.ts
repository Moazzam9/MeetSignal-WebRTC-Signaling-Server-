import { Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import {
  SIGNALING_PROTOCOL_VERSION,
  type AdmittedEventPayload,
  type AnswerEventPayload,
  type ChatEventPayload,
  type ChatHistoryAckPayload,
  type DeniedEventPayload,
  type IceCandidateEventPayload,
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
  type RoleChangedEventPayload,
  type RaiseHandUpdatePayload,
  type RoomClosedEventPayload,
  type ScreenShareEventPayload,
  type SignalingErrorCode,
  type SignalingErrorEventPayload,
  type SignalingEventName,
  type WaitingUpdatedEventPayload,
} from '@meetsignal/shared';
import type { DefaultEventsMap, Server, Socket } from 'socket.io';
import { runWithCorrelationId, sanitizeCorrelationId } from '../common/correlation';
import type { EnvConfig } from '../config/env';
import { MetricsService, type SignalingOutcome } from '../metrics/metrics.service';
import {
  admitAllEventSchema,
  admitEventSchema,
  answerEventSchema,
  chatEventSchema,
  chatHistoryEventSchema,
  denyEventSchema,
  iceCandidateEventSchema,
  joinEventSchema,
  kickEventSchema,
  leaveEventSchema,
  lockEventSchema,
  muteRequestEventSchema,
  muteResponseEventSchema,
  muteStateEventSchema,
  offerEventSchema,
  parseVersionedPayload,
  raiseHandEventSchema,
  screenShareEventSchema,
  setPermissionsEventSchema,
  setRoleEventSchema,
  setWaitingRoomEventSchema,
} from './signaling.schemas';
import {
  type AdmitPeerResult,
  type HandshakeIdentity,
  SignalingDomainError,
  SignalingService,
} from './signaling.service';
import { SocketRateLimiter } from './socket-rate-limiter';

interface SignalingSocketData {
  identity?: HandshakeIdentity;
  correlationId?: string;
}

type AuthenticatedSocket = Socket<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  SignalingSocketData
>;

@WebSocketGateway()
export class SignalingGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  @WebSocketServer()
  private server!: Server;

  private readonly logger = new Logger(SignalingGateway.name);
  private readonly rateLimiter = new SocketRateLimiter();
  private readonly chatRateLimiter = new SocketRateLimiter();
  private sweepTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly signalingService: SignalingService,
    private readonly configService: ConfigService<EnvConfig, true>,
    private readonly metricsService: MetricsService,
  ) {}

  afterInit(server: Server): void {
    server.use((socket, next) => {
      const correlationId = sanitizeCorrelationId(socket.handshake.headers['x-correlation-id']);
      (socket.data as SignalingSocketData).correlationId = correlationId;

      runWithCorrelationId(correlationId, () => {
        void this.signalingService
          .authenticateHandshake(socket.handshake)
          .then((identity) => {
            (socket.data as SignalingSocketData).identity = identity;
            next();
          })
          .catch((error: unknown) => {
            const code = error instanceof SignalingDomainError ? error.code : 'UNAUTHORIZED';
            const message = error instanceof Error ? error.message : 'Unauthorized';
            this.logger.warn(
              { socketId: socket.id, correlationId, code },
              'Rejected WebSocket handshake',
            );
            next(new Error(`${code}: ${message}`));
          });
      });
    });

    const intervalMs = this.configService.get('SIGNALING_CLEANUP_INTERVAL_MS', { infer: true });
    this.sweepTimer = setInterval(() => {
      this.cleanupExpiredSessions().catch((error: unknown) => {
        this.logger.error({ err: error }, 'Expired session/room sweep failed');
      });
    }, intervalMs);
    this.sweepTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer !== undefined) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
    this.rateLimiter.clearAll();
    this.chatRateLimiter.clearAll();
  }

  handleConnection(client: AuthenticatedSocket): void {
    if (!client.data.identity) {
      client.disconnect(true);
      return;
    }

    this.metricsService.incConnectedSockets();

    if (client.recovered) {
      const recovered = this.signalingService.recoverSocket(client.id);
      if (recovered) {
        this.logger.log(
          {
            socketId: client.id,
            correlationId: client.data.correlationId,
            roomSlug: recovered.roomSlug,
            peerId: recovered.peerId,
          },
          'Socket.IO connection state recovered for active peer',
        );
      }
      this.syncRoomMetrics();
    }

    client.conn.on('packet', () => {
      this.signalingService.touchSocket(client.id);
    });
  }

  handleDisconnect(client: AuthenticatedSocket): void {
    this.metricsService.decConnectedSockets();
    this.rateLimiter.clear(client.id);
    this.chatRateLimiter.clear(client.id);
    const disconnect = this.signalingService.handleDisconnect(client.id);
    if (disconnect?.waitingLeft) {
      this.emitWaitingUpdated(disconnect.roomSlug);
    }
    this.syncRoomMetrics();
  }

  @SubscribeMessage('join')
  async handleJoin(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): Promise<JoinAckPayload> {
    return this.measureAsyncEvent<JoinAckPayload>(client, 'join', async () => {
      if (!this.consumeRateLimit(client, 'join')) {
        return {
          outcome: 'rate_limited',
          result: {
            ok: false,
            v: SIGNALING_PROTOCOL_VERSION,
            error: { code: 'RATE_LIMITED', message: 'Rate limit exceeded' },
          },
        };
      }

      const identity = client.data.identity;
      if (!identity) {
        this.emitError(client, 'UNAUTHORIZED', 'Unauthenticated socket', 'join');
        client.disconnect(true);
        return {
          outcome: 'error',
          result: {
            ok: false,
            v: SIGNALING_PROTOCOL_VERSION,
            error: { code: 'UNAUTHORIZED', message: 'Unauthenticated socket' },
          },
        };
      }

      const parsed = parseVersionedPayload(joinEventSchema, rawPayload);
      if (!parsed.ok) {
        this.emitError(client, parsed.code, parsed.message, 'join');
        return {
          outcome: 'error',
          result: {
            ok: false,
            v: SIGNALING_PROTOCOL_VERSION,
            error: { code: parsed.code, message: parsed.message },
          },
        };
      }

      try {
        const result = await this.signalingService.joinRoom(client.id, identity, parsed.data);

        if (result.supersededSocketId) {
          const previousSocket = this.server.sockets.sockets.get(result.supersededSocketId);
          if (previousSocket) {
            this.emitError(
              previousSocket,
              'DUPLICATE_SESSION',
              'Session superseded by a newer tab or window',
              'join',
            );
            await previousSocket.leave(result.roomSlug);
            previousSocket.disconnect(true);
          }
        }

        if (result.admission === 'waiting') {
          this.emitWaitingUpdated(result.roomSlug);
          this.syncRoomMetrics();
          return {
            outcome: 'ok',
            result: {
              ok: true,
              v: SIGNALING_PROTOCOL_VERSION,
              roomSlug: result.roomSlug,
              self: result.self,
              peers: [],
              locked: result.locked,
              resumed: false,
              admission: 'waiting',
              waitingRoomEnabled: true,
              waitingPeers: [],
              chatHistory: [],
              permissions: result.permissions,
            },
          };
        }

        await client.join(result.roomSlug);

        if (!result.reconnected && !result.supersededSocketId) {
          const joinedEvent: PeerJoinedEventPayload = {
            v: SIGNALING_PROTOCOL_VERSION,
            roomSlug: result.roomSlug,
            peer: result.self,
          };
          client.to(result.roomSlug).emit('peer-joined', joinedEvent);
        }

        this.syncRoomMetrics();

        return {
          outcome: 'ok',
          result: {
            ok: true,
            v: SIGNALING_PROTOCOL_VERSION,
            roomSlug: result.roomSlug,
            self: result.self,
            peers: result.peers,
            locked: result.locked,
            resumed: result.reconnected,
            admission: 'admitted',
            waitingRoomEnabled: result.waitingRoomEnabled,
            waitingPeers: result.waitingPeers,
            chatHistory: result.chatHistory,
            permissions: result.permissions,
          },
        };
      } catch (error: unknown) {
        const domainErr = this.toDomainError(error);
        this.emitError(client, domainErr.code, domainErr.message, 'join');
        return {
          outcome: 'error',
          result: {
            ok: false,
            v: SIGNALING_PROTOCOL_VERSION,
            error: { code: domainErr.code, message: domainErr.message },
          },
        };
      }
    });
  }

  @SubscribeMessage('offer')
  handleOffer(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): { ok: boolean } {
    return this.relayPeerEvent(client, 'offer', offerEventSchema, rawPayload, (sender, data) => {
      const payload: OfferEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: data.roomSlug,
        targetPeerId: data.targetPeerId,
        fromPeerId: sender.peerId,
        sdp: data.sdp,
      };
      return payload;
    });
  }

  @SubscribeMessage('answer')
  handleAnswer(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): { ok: boolean } {
    return this.relayPeerEvent(client, 'answer', answerEventSchema, rawPayload, (sender, data) => {
      const payload: AnswerEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: data.roomSlug,
        targetPeerId: data.targetPeerId,
        fromPeerId: sender.peerId,
        sdp: data.sdp,
      };
      return payload;
    });
  }

  @SubscribeMessage('ice-candidate')
  handleIceCandidate(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): { ok: boolean } {
    return this.relayPeerEvent(
      client,
      'ice-candidate',
      iceCandidateEventSchema,
      rawPayload,
      (sender, data) => {
        const candidate: IceCandidateEventPayload['candidate'] = {
          candidate: data.candidate.candidate,
          ...(data.candidate.sdpMid !== undefined ? { sdpMid: data.candidate.sdpMid } : {}),
          ...(data.candidate.sdpMLineIndex !== undefined
            ? { sdpMLineIndex: data.candidate.sdpMLineIndex }
            : {}),
          ...(data.candidate.usernameFragment !== undefined
            ? { usernameFragment: data.candidate.usernameFragment }
            : {}),
        };
        const payload: IceCandidateEventPayload = {
          v: SIGNALING_PROTOCOL_VERSION,
          roomSlug: data.roomSlug,
          targetPeerId: data.targetPeerId,
          fromPeerId: sender.peerId,
          candidate,
        };
        return payload;
      },
    );
  }

  @SubscribeMessage('chat')
  handleChat(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): { ok: boolean; id?: string; sentAt?: string } {
    if (!this.consumeRateLimit(client, 'chat')) {
      return { ok: false };
    }
    if (!this.chatRateLimiter.consume(client.id, 12, 10000)) {
      this.emitError(
        client,
        'RATE_LIMITED',
        'Chat rate limit exceeded (12 messages / 10000ms)',
        'chat',
      );
      return { ok: false };
    }

    const parsed = parseVersionedPayload(chatEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'chat');
      return { ok: false };
    }

    try {
      const saved = this.signalingService.recordChatMessage(
        client.id,
        parsed.data.roomSlug,
        parsed.data.message,
        parsed.data.id,
      );
      const payload: ChatEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        id: saved.id,
        roomSlug: parsed.data.roomSlug,
        message: saved.text,
        fromPeerId: saved.senderPeerId,
        displayName: saved.senderName,
        sentAt: saved.sentAt,
      };
      this.server.to(parsed.data.roomSlug).emit('chat', payload);
      return { ok: true, id: saved.id, sentAt: saved.sentAt };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'chat');
      return { ok: false };
    }
  }

  @SubscribeMessage('chat-history')
  handleChatHistory(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): ChatHistoryAckPayload {
    if (!this.consumeRateLimit(client, 'chat-history')) {
      return {
        ok: false,
        v: SIGNALING_PROTOCOL_VERSION,
        error: { code: 'RATE_LIMITED', message: 'Rate limit exceeded' },
      };
    }

    const parsed = parseVersionedPayload(chatHistoryEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'chat-history');
      return {
        ok: false,
        v: SIGNALING_PROTOCOL_VERSION,
        error: { code: parsed.code, message: parsed.message },
      };
    }

    try {
      const messages = this.signalingService.getChatHistory(client.id, parsed.data.roomSlug);
      return {
        ok: true,
        v: SIGNALING_PROTOCOL_VERSION,
        messages,
      };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'chat-history');
      return {
        ok: false,
        v: SIGNALING_PROTOCOL_VERSION,
        error: { code: domainErr.code, message: domainErr.message },
      };
    }
  }

  @SubscribeMessage('mute-state')
  handleMuteState(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): { ok: boolean } {
    if (!this.consumeRateLimit(client, 'mute-state')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(muteStateEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'mute-state');
      return { ok: false };
    }

    try {
      const peer = this.signalingService.updateMuteState(
        client.id,
        parsed.data.roomSlug,
        parsed.data.audioMuted,
        parsed.data.videoMuted,
      );
      const payload: MuteStateEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: parsed.data.roomSlug,
        peerId: peer.peerId,
        audioMuted: peer.audioMuted,
        videoMuted: peer.videoMuted,
      };
      this.server.to(parsed.data.roomSlug).emit('mute-state', payload);
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'mute-state');
      return { ok: false };
    }
  }

  @SubscribeMessage('lock')
  async handleLock(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): Promise<{ ok: boolean }> {
    if (!this.consumeRateLimit(client, 'lock')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(lockEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'lock');
      return { ok: false };
    }

    try {
      const updated = await this.signalingService.setRoomLock(
        client.id,
        parsed.data.roomSlug,
        parsed.data.locked,
      );
      const payload: LockEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: updated.roomSlug,
        locked: updated.locked,
        byPeerId: updated.byPeerId,
      };
      this.server.to(updated.roomSlug).emit('lock', payload);
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'lock');
      return { ok: false };
    }
  }

  @SubscribeMessage('kick')
  async handleKick(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): Promise<{ ok: boolean }> {
    if (!this.consumeRateLimit(client, 'kick')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(kickEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'kick');
      return { ok: false };
    }

    try {
      const result = await this.signalingService.kickPeer(
        client.id,
        parsed.data.roomSlug,
        parsed.data.targetPeerId,
      );

      const kickPayload: KickEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: result.roomSlug,
        targetPeerId: result.targetPeerId,
        byPeerId: result.byPeerId,
        ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
      };

      const targetSocket = this.server.sockets.sockets.get(result.targetSocketId);
      if (targetSocket) {
        targetSocket.emit('kick', kickPayload);
        await targetSocket.leave(result.roomSlug);
        targetSocket.disconnect(true);
      }

      const leftPayload: PeerLeftEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: result.roomSlug,
        peerId: result.targetPeerId,
        reason: 'kicked',
      };
      this.server.to(result.roomSlug).emit('peer-left', leftPayload);
      this.syncRoomMetrics();
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'kick');
      return { ok: false };
    }
  }

  @SubscribeMessage('leave')
  async handleLeave(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): Promise<{ ok: boolean }> {
    if (!this.consumeRateLimit(client, 'leave')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(leaveEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'leave');
      return { ok: false };
    }

    try {
      const result = this.signalingService.leaveRoom(client.id, parsed.data.roomSlug);
      await client.leave(result.roomSlug);

      if (result.wasWaiting) {
        this.emitWaitingUpdated(result.roomSlug);
      } else {
        const leftPayload: PeerLeftEventPayload = {
          v: SIGNALING_PROTOCOL_VERSION,
          roomSlug: result.roomSlug,
          peerId: result.peerId,
          reason: result.reason,
        };
        client.to(result.roomSlug).emit('peer-left', leftPayload);
      }
      this.syncRoomMetrics();
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'leave');
      return { ok: false };
    }
  }

  @SubscribeMessage('admit')
  async handleAdmit(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): Promise<{ ok: boolean }> {
    if (!this.consumeRateLimit(client, 'admit')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(admitEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'admit');
      return { ok: false };
    }

    try {
      const result = await this.signalingService.admitPeer(
        client.id,
        parsed.data.roomSlug,
        parsed.data.targetPeerId,
      );
      await this.promoteAdmittedSocket(result);
      this.emitWaitingUpdated(result.roomSlug);
      this.syncRoomMetrics();
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'admit');
      return { ok: false };
    }
  }

  @SubscribeMessage('deny')
  async handleDeny(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): Promise<{ ok: boolean }> {
    if (!this.consumeRateLimit(client, 'deny')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(denyEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'deny');
      return { ok: false };
    }

    try {
      const result = this.signalingService.denyPeer(
        client.id,
        parsed.data.roomSlug,
        parsed.data.targetPeerId,
      );
      const targetSocket = this.server.sockets.sockets.get(result.targetSocketId);
      if (targetSocket) {
        const denied: DeniedEventPayload = {
          v: SIGNALING_PROTOCOL_VERSION,
          roomSlug: result.roomSlug,
          ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
        };
        targetSocket.emit('denied', denied);
        await targetSocket.leave(result.roomSlug);
        targetSocket.disconnect(true);
      }
      this.emitWaitingUpdated(result.roomSlug);
      this.syncRoomMetrics();
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'deny');
      return { ok: false };
    }
  }

  @SubscribeMessage('admit-all')
  async handleAdmitAll(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): Promise<{ ok: boolean }> {
    if (!this.consumeRateLimit(client, 'admit-all')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(admitAllEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'admit-all');
      return { ok: false };
    }

    try {
      const result = await this.signalingService.admitAll(client.id, parsed.data.roomSlug);
      for (const admitted of result.admitted) {
        await this.promoteAdmittedSocket(admitted);
      }
      this.emitWaitingUpdated(result.roomSlug);
      this.syncRoomMetrics();
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'admit-all');
      return { ok: false };
    }
  }

  @SubscribeMessage('set-waiting-room')
  async handleSetWaitingRoom(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): Promise<{ ok: boolean }> {
    if (!this.consumeRateLimit(client, 'set-waiting-room')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(setWaitingRoomEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'set-waiting-room');
      return { ok: false };
    }

    try {
      const result = await this.signalingService.setWaitingRoomEnabled(
        client.id,
        parsed.data.roomSlug,
        parsed.data.enabled,
      );
      for (const admitted of result.admitted) {
        await this.promoteAdmittedSocket(admitted);
      }
      this.emitWaitingUpdated(result.roomSlug);
      this.syncRoomMetrics();
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'set-waiting-room');
      return { ok: false };
    }
  }

  @SubscribeMessage('set-role')
  async handleSetRole(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): Promise<{ ok: boolean }> {
    if (!this.consumeRateLimit(client, 'set-role')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(setRoleEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'set-role');
      return { ok: false };
    }

    try {
      const result = await this.signalingService.setParticipantRole(
        client.id,
        parsed.data.roomSlug,
        parsed.data.targetPeerId,
        parsed.data.role,
      );
      const payload: RoleChangedEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: result.roomSlug,
        peerId: result.targetPeerId,
        role: result.role,
        byPeerId: result.byPeerId,
      };
      this.server.to(result.roomSlug).emit('role-changed', payload);
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'set-role');
      return { ok: false };
    }
  }

  @SubscribeMessage('mute-request')
  handleMuteRequest(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): { ok: boolean } {
    if (!this.consumeRateLimit(client, 'mute-request')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(muteRequestEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'mute-request');
      return { ok: false };
    }

    try {
      const result = this.signalingService.requestMute(
        client.id,
        parsed.data.roomSlug,
        parsed.data.targetPeerId,
      );
      const payload: MuteRequestEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: result.roomSlug,
        targetPeerId: result.targetPeerId,
        byPeerId: result.byPeerId,
        byName: result.byName,
      };
      this.server.to(result.targetSocketId).emit('mute-request', payload);
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'mute-request');
      return { ok: false };
    }
  }

  @SubscribeMessage('mute-response')
  handleMuteResponse(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): { ok: boolean } {
    if (!this.consumeRateLimit(client, 'mute-response')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(muteResponseEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'mute-response');
      return { ok: false };
    }

    try {
      const result = this.signalingService.respondToMute(
        client.id,
        parsed.data.roomSlug,
        parsed.data.accepted,
      );
      const payload: MuteResponseEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: result.roomSlug,
        targetPeerId: result.targetPeerId,
        accepted: result.accepted,
      };
      this.server.to(result.roomSlug).emit('mute-response', payload);
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'mute-response');
      return { ok: false };
    }
  }

  @SubscribeMessage('set-permissions')
  async handleSetPermissions(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): Promise<{ ok: boolean }> {
    if (!this.consumeRateLimit(client, 'set-permissions')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(setPermissionsEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'set-permissions');
      return { ok: false };
    }

    try {
      const result = await this.signalingService.setRoomPermissions(
        client.id,
        parsed.data.roomSlug,
        parsed.data.chat,
        parsed.data.screenShare,
      );
      const payload: PermissionsChangedEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: result.roomSlug,
        chat: result.chat,
        screenShare: result.screenShare,
        byPeerId: result.byPeerId,
      };
      this.server.to(result.roomSlug).emit('permissions-changed', payload);
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'set-permissions');
      return { ok: false };
    }
  }

  @SubscribeMessage('screen-share')
  handleScreenShare(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): { ok: boolean } {
    if (!this.consumeRateLimit(client, 'screen-share')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(screenShareEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'screen-share');
      return { ok: false };
    }

    try {
      const result = this.signalingService.setScreenShareState(
        client.id,
        parsed.data.roomSlug,
        parsed.data.sharing,
      );
      const payload: ScreenShareEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: result.roomSlug,
        peerId: result.peerId,
        sharing: result.sharing,
      };
      this.server.to(result.roomSlug).emit('screen-share', payload);
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'screen-share');
      return { ok: false };
    }
  }

  @SubscribeMessage('raise-hand')
  handleRaiseHand(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() rawPayload: unknown,
  ): { ok: boolean } {
    if (!this.consumeRateLimit(client, 'raise-hand')) {
      return { ok: false };
    }

    const parsed = parseVersionedPayload(raiseHandEventSchema, rawPayload);
    if (!parsed.ok) {
      this.emitError(client, parsed.code, parsed.message, 'raise-hand');
      return { ok: false };
    }

    try {
      const result = this.signalingService.setHandRaised(
        client.id,
        parsed.data.roomSlug,
        parsed.data.raised,
      );
      const payload: RaiseHandUpdatePayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: result.roomSlug,
        peerId: result.peerId,
        raised: result.raised,
      };
      this.server.to(result.roomSlug).emit('raise-hand', payload);
      return { ok: true };
    } catch (error: unknown) {
      const domainErr = this.toDomainError(error);
      this.emitError(client, domainErr.code, domainErr.message, 'raise-hand');
      return { ok: false };
    }
  }

  private relayPeerEvent<T extends { v: number; roomSlug: string; targetPeerId: string }>(
    client: AuthenticatedSocket,
    eventName: SignalingEventName,
    schema: Parameters<typeof parseVersionedPayload<T>>[0],
    rawPayload: unknown,
    buildPayload: (sender: { peerId: string }, data: T) => object,
  ): { ok: boolean } {
    return this.measureSyncEvent<{ ok: boolean }>(client, eventName, () => {
      if (!this.consumeRateLimit(client, eventName)) {
        return { outcome: 'rate_limited', result: { ok: false } };
      }

      const parsed = parseVersionedPayload(schema, rawPayload);
      if (!parsed.ok) {
        this.emitError(client, parsed.code, parsed.message, eventName);
        return { outcome: 'error', result: { ok: false } };
      }

      try {
        const sender = this.signalingService.assertJoinedPeer(client.id, parsed.data.roomSlug);
        const target = this.signalingService.resolveTargetPeer(
          parsed.data.roomSlug,
          sender.peerId,
          parsed.data.targetPeerId,
        );
        const outbound = buildPayload(sender, parsed.data);
        this.server.to(target.socketId).emit(eventName, outbound);
        return { outcome: 'ok', result: { ok: true } };
      } catch (error: unknown) {
        const domainErr = this.toDomainError(error);
        this.emitError(client, domainErr.code, domainErr.message, eventName);
        return { outcome: 'error', result: { ok: false } };
      }
    });
  }

  private async cleanupExpiredSessions(): Promise<void> {
    const expired = this.signalingService.sweepExpiredSessions();
    for (const entry of expired) {
      const socket = this.server.sockets.sockets.get(entry.socketId);
      if (socket) {
        this.emitError(socket, 'UNAUTHORIZED', 'Signaling session expired due to timeout');
        void socket.leave(entry.roomSlug);
        socket.disconnect(true);
      }

      const leftPayload: PeerLeftEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: entry.roomSlug,
        peerId: entry.peerId,
        reason: 'timeout',
      };
      this.server.to(entry.roomSlug).emit('peer-left', leftPayload);
    }

    const expiredRooms = await this.signalingService.sweepExpiredRooms();
    for (const room of expiredRooms) {
      const payload: RoomClosedEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: room.roomSlug,
        reason: 'room-closed',
        closedAt: room.closedAt,
      };
      for (const socketId of room.socketIds) {
        const socket = this.server.sockets.sockets.get(socketId);
        if (socket) {
          socket.emit('room-closed', payload);
          await socket.leave(room.roomSlug);
          socket.disconnect(true);
        }
      }
    }

    if (expired.length > 0 || expiredRooms.length > 0) {
      this.syncRoomMetrics();
    }
  }

  async evictRoomOnClose(roomSlug: string, closedAt: string): Promise<void> {
    const { socketIds } = this.signalingService.closeRoomRuntime(roomSlug);
    const payload: RoomClosedEventPayload = {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      reason: 'room-closed',
      closedAt,
    };

    for (const socketId of socketIds) {
      const targetSocket = this.server.sockets.sockets.get(socketId);
      if (targetSocket) {
        targetSocket.emit('room-closed', payload);
        await targetSocket.leave(roomSlug);
        targetSocket.disconnect(true);
      }
    }

    this.syncRoomMetrics();
  }

  private syncRoomMetrics(): void {
    this.metricsService.setActiveRooms(this.signalingService.getActiveRoomCount());
    this.metricsService.setActivePeers(this.signalingService.getActivePeerCount());
  }

  private async promoteAdmittedSocket(result: AdmitPeerResult): Promise<void> {
    const targetSocket = this.server.sockets.sockets.get(result.admittedSocketId);
    if (targetSocket) {
      await targetSocket.join(result.roomSlug);
      const admitted: AdmittedEventPayload = {
        v: SIGNALING_PROTOCOL_VERSION,
        roomSlug: result.roomSlug,
        self: result.admitted.self,
        peers: result.admitted.peers,
        locked: result.admitted.locked,
        chatHistory: result.admitted.chatHistory,
        permissions: result.admitted.permissions,
      };
      targetSocket.emit('admitted', admitted);
    }

    const joinedEvent: PeerJoinedEventPayload = {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug: result.roomSlug,
      peer: result.admitted.self,
    };
    this.server
      .to(result.roomSlug)
      .except(result.admittedSocketId)
      .emit('peer-joined', joinedEvent);
  }

  private emitWaitingUpdated(roomSlug: string): void {
    const payload: WaitingUpdatedEventPayload = {
      v: SIGNALING_PROTOCOL_VERSION,
      roomSlug,
      waitingPeers: this.signalingService.listWaitingPeers(roomSlug),
      waitingRoomEnabled: this.signalingService.isWaitingRoomEnabled(roomSlug),
    };
    for (const socketId of this.signalingService.listStaffSocketIds(roomSlug)) {
      this.server.to(socketId).emit('waiting-updated', payload);
    }
  }

  private async measureAsyncEvent<R>(
    client: AuthenticatedSocket,
    event: SignalingEventName,
    fn: () => Promise<{ outcome: SignalingOutcome; result: R }>,
  ): Promise<R> {
    const correlationId = client.data.correlationId ?? client.id;
    const startNs = process.hrtime.bigint();
    return runWithCorrelationId(correlationId, async () => {
      const { outcome, result } = await fn();
      const durationSec = Number(process.hrtime.bigint() - startNs) / 1_000_000_000;
      this.metricsService.observeSignalingEvent(event, outcome, durationSec);
      return result;
    });
  }

  private measureSyncEvent<R>(
    client: AuthenticatedSocket,
    event: SignalingEventName,
    fn: () => { outcome: SignalingOutcome; result: R },
  ): R {
    const correlationId = client.data.correlationId ?? client.id;
    const startNs = process.hrtime.bigint();
    return runWithCorrelationId(correlationId, () => {
      const { outcome, result } = fn();
      const durationSec = Number(process.hrtime.bigint() - startNs) / 1_000_000_000;
      this.metricsService.observeSignalingEvent(event, outcome, durationSec);
      return result;
    });
  }

  private consumeRateLimit(client: Socket, event: SignalingEventName): boolean {
    const max = this.configService.get('SIGNALING_RATE_LIMIT_MAX', { infer: true });
    const windowMs = this.configService.get('SIGNALING_RATE_LIMIT_WINDOW_MS', { infer: true });
    if (this.rateLimiter.consume(client.id, max, windowMs)) {
      return true;
    }

    this.emitError(
      client,
      'RATE_LIMITED',
      `Signaling rate limit exceeded (${String(max)} events / ${String(windowMs)}ms)`,
      event,
    );
    return false;
  }

  private emitError(
    target: Socket,
    code: SignalingErrorCode,
    message: string,
    event?: SignalingEventName,
  ): void {
    const payload: SignalingErrorEventPayload = {
      v: SIGNALING_PROTOCOL_VERSION,
      code,
      message,
      ...(event !== undefined ? { event } : {}),
    };
    target.emit('error', payload);
  }

  private toDomainError(error: unknown): SignalingDomainError {
    if (error instanceof SignalingDomainError) {
      return error;
    }
    const message = error instanceof Error ? error.message : 'Signaling operation failed';
    return new SignalingDomainError('INVALID_PAYLOAD', message);
  }
}
