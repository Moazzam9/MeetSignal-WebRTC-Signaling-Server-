import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  type ChatHistoryMessage,
  MAX_ROOM_PARTICIPANTS,
  ROOM_CHAT_HISTORY_LIMIT,
  type PeerInfo,
  type PeerLeaveReason,
  type RoomRole,
  type SignalingErrorCode,
} from '@meetsignal/shared';
import { randomUUID } from 'node:crypto';
import type { Handshake } from 'socket.io/dist/socket-types';
import type { AccessTokenPayload } from '../auth/auth.constants';
import { InviteTokenService } from '../auth/invite-token.service';
import { verifySecret } from '../common/password.util';
import type { EnvConfig } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { PeerSessionMachine } from './peer-session.machine';

export type HandshakeIdentity =
  | {
      kind: 'user';
      userId: string;
      email: string;
      displayName: string;
    }
  | {
      kind: 'guest';
      roomId: string;
      slug: string;
      guestName: string;
      jti: string;
    };

export class SignalingDomainError extends Error {
  constructor(
    readonly code: SignalingErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SignalingDomainError';
  }
}

interface RoomRuntime {
  roomId: string;
  slug: string;
  hostId: string;
  locked: boolean;
  kickedKeys: Set<string>;
  peersByPeerId: Map<string, PeerSessionMachine>;
  peerIdByParticipantKey: Map<string, string>;
  chatHistory: ChatHistoryMessage[];
}

export interface JoinRoomResult {
  roomSlug: string;
  self: PeerInfo;
  peers: PeerInfo[];
  locked: boolean;
  reconnected: boolean;
  chatHistory: ChatHistoryMessage[];
  supersededSocketId?: string;
}

export interface LeaveRoomResult {
  roomSlug: string;
  peerId: string;
  reason: PeerLeaveReason;
  roomCleanedUp: boolean;
}

export interface KickPeerResult {
  roomSlug: string;
  targetPeerId: string;
  targetSocketId: string;
  byPeerId: string;
  roomCleanedUp: boolean;
}

export interface ExpiredSessionCleanup {
  roomSlug: string;
  peerId: string;
  socketId: string;
  roomCleanedUp: boolean;
}

@Injectable()
export class SignalingService implements OnModuleInit {
  private readonly logger = new Logger(SignalingService.name);
  private readonly rooms = new Map<string, RoomRuntime>();
  private readonly socketToPeer = new Map<string, { roomSlug: string; peerId: string }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly inviteTokenService: InviteTokenService,
    private readonly configService: ConfigService<EnvConfig, true>,
  ) {}

  onModuleInit(): void {
    const redisUrl = this.configService.get('REDIS_URL', { infer: true });
    if (redisUrl) {
      this.logger.warn(
        'REDIS_URL is set, but MeetSignal signaling room/session state is held in process memory; run as a single API instance until multi-instance Redis state is built.',
      );
    }
  }

  async authenticateHandshake(handshake: Handshake): Promise<HandshakeIdentity> {
    const auth = handshake.auth as Record<string, unknown> | undefined;
    const rawBearer = this.extractBearer(auth?.['token'], handshake.headers['authorization']);

    if (rawBearer !== null) {
      const secret = this.configService.get('JWT_ACCESS_SECRET', { infer: true });
      try {
        const payload = await this.jwtService.verifyAsync<AccessTokenPayload>(rawBearer, {
          secret,
        });
        return {
          kind: 'user',
          userId: payload.sub,
          email: payload.email,
          displayName: payload.displayName,
        };
      } catch {
        throw new SignalingDomainError('UNAUTHORIZED', 'Invalid or expired access token');
      }
    }

    const inviteToken = auth?.['inviteToken'];
    const guestName = auth?.['guestName'];
    if (typeof inviteToken === 'string' && inviteToken.trim().length > 0) {
      if (
        typeof guestName !== 'string' ||
        guestName.trim().length < 2 ||
        guestName.trim().length > 64
      ) {
        throw new SignalingDomainError(
          'UNAUTHORIZED',
          'guestName (2-64 chars) is required with an inviteToken',
        );
      }

      try {
        const verified = this.inviteTokenService.verifyInvite(inviteToken.trim());
        return {
          kind: 'guest',
          roomId: verified.rid,
          slug: verified.slug,
          guestName: guestName.trim(),
          jti: verified.jti,
        };
      } catch {
        throw new SignalingDomainError('UNAUTHORIZED', 'Invalid or expired invite token');
      }
    }

    throw new SignalingDomainError('UNAUTHORIZED', 'Missing handshake credentials');
  }

  async joinRoom(
    socketId: string,
    identity: HandshakeIdentity,
    params: { roomSlug: string; passcode?: string | undefined },
  ): Promise<JoinRoomResult> {
    const existingBinding = this.socketToPeer.get(socketId);
    if (existingBinding && existingBinding.roomSlug !== params.roomSlug) {
      throw new SignalingDomainError(
        'FORBIDDEN',
        'Socket is already joined to a different room; leave first',
      );
    }

    if (identity.kind === 'guest' && identity.slug !== params.roomSlug) {
      throw new SignalingDomainError(
        'UNAUTHORIZED',
        'Guest invite token is not valid for this room',
      );
    }

    const dbRoom = await this.prisma.room.findUnique({
      where: { slug: params.roomSlug },
      select: {
        id: true,
        slug: true,
        hostId: true,
        status: true,
        passcodeHash: true,
      },
    });

    if (!dbRoom) {
      throw new SignalingDomainError('ROOM_NOT_FOUND', 'Room not found');
    }

    if (identity.kind === 'guest' && identity.roomId !== dbRoom.id) {
      throw new SignalingDomainError('UNAUTHORIZED', 'Guest invite token does not match this room');
    }

    if (dbRoom.status === 'CLOSED') {
      throw new SignalingDomainError('ROOM_CLOSED', 'Room is closed');
    }

    if (dbRoom.passcodeHash !== null) {
      if (!params.passcode) {
        throw new SignalingDomainError('INVALID_PASSCODE', 'Room passcode is required');
      }
      const validPasscode = await verifySecret(dbRoom.passcodeHash, params.passcode);
      if (!validPasscode) {
        throw new SignalingDomainError('INVALID_PASSCODE', 'Invalid room passcode');
      }
    }

    const room = this.getOrCreateRoomRuntime(dbRoom);
    const participantKey = this.computeParticipantKey(identity);

    if (room.kickedKeys.has(participantKey)) {
      throw new SignalingDomainError('KICKED', 'You have been removed from this room');
    }

    const role: RoomRole =
      identity.kind === 'user' && identity.userId === room.hostId ? 'HOST' : 'PARTICIPANT';

    const existingPeerId = room.peerIdByParticipantKey.get(participantKey);
    const existingPeer = existingPeerId ? room.peersByPeerId.get(existingPeerId) : undefined;

    if (existingPeer && existingPeer.state !== 'closed') {
      const wasReconnecting = existingPeer.state === 'reconnecting';
      const previousSocketId = existingPeer.replaceSocket(socketId);
      if (previousSocketId !== socketId) {
        this.socketToPeer.delete(previousSocketId);
      }
      this.socketToPeer.set(socketId, { roomSlug: room.slug, peerId: existingPeer.peerId });

      if (identity.kind === 'user') {
        await this.persistRoomMembership(dbRoom.id, identity.userId, role);
      }

      return {
        roomSlug: room.slug,
        self: existingPeer.toPeerInfo(),
        peers: this.listOtherPeers(room, existingPeer.peerId),
        locked: room.locked,
        reconnected: wasReconnecting,
        chatHistory: [...room.chatHistory],
        ...(previousSocketId !== socketId && !wasReconnecting
          ? { supersededSocketId: previousSocketId }
          : {}),
      };
    }

    if (room.locked && role !== 'HOST') {
      throw new SignalingDomainError('ROOM_LOCKED', 'Room is currently locked by the host');
    }

    if (room.peersByPeerId.size >= MAX_ROOM_PARTICIPANTS) {
      throw new SignalingDomainError(
        'ROOM_FULL',
        `Room participant limit (${String(MAX_ROOM_PARTICIPANTS)}) reached`,
      );
    }

    const peerId = `peer_${randomUUID().slice(0, 12)}`;
    const session = new PeerSessionMachine({
      peerId,
      participantKey,
      roomSlug: room.slug,
      socketId,
      displayName: identity.kind === 'user' ? identity.displayName : identity.guestName,
      role,
      guest: identity.kind === 'guest',
    });
    session.markConnected(socketId);

    room.peersByPeerId.set(peerId, session);
    room.peerIdByParticipantKey.set(participantKey, peerId);
    this.socketToPeer.set(socketId, { roomSlug: room.slug, peerId });

    if (identity.kind === 'user') {
      await this.persistRoomMembership(dbRoom.id, identity.userId, role);
    }

    return {
      roomSlug: room.slug,
      self: session.toPeerInfo(),
      peers: this.listOtherPeers(room, peerId),
      locked: room.locked,
      reconnected: false,
      chatHistory: [...room.chatHistory],
    };
  }

  recordChatMessage(
    socketId: string,
    roomSlug: string,
    text: string,
    messageId?: string,
  ): ChatHistoryMessage {
    const peer = this.assertJoinedPeer(socketId, roomSlug);
    const room = this.rooms.get(roomSlug);
    if (!room) {
      throw new SignalingDomainError('ROOM_NOT_FOUND', 'Room not found');
    }

    const id = messageId && messageId.trim().length > 0 ? messageId.trim() : randomUUID();
    const existing = room.chatHistory.find((entry) => entry.id === id);
    if (existing) {
      return existing;
    }

    const saved: ChatHistoryMessage = {
      id,
      senderPeerId: peer.peerId,
      senderName: peer.displayName,
      text,
      sentAt: new Date().toISOString(),
    };
    room.chatHistory.push(saved);
    while (room.chatHistory.length > ROOM_CHAT_HISTORY_LIMIT) {
      room.chatHistory.shift();
    }
    return saved;
  }

  getChatHistory(socketId: string, roomSlug: string): ChatHistoryMessage[] {
    this.assertJoinedPeer(socketId, roomSlug);
    const room = this.rooms.get(roomSlug);
    if (!room) {
      throw new SignalingDomainError('ROOM_NOT_FOUND', 'Room not found');
    }
    return [...room.chatHistory];
  }

  assertJoinedPeer(socketId: string, roomSlug: string): PeerSessionMachine {
    const binding = this.socketToPeer.get(socketId);
    if (!binding || binding.roomSlug !== roomSlug) {
      throw new SignalingDomainError('NOT_IN_ROOM', 'You must join this room before signaling');
    }

    const room = this.rooms.get(roomSlug);
    const peer = room?.peersByPeerId.get(binding.peerId);
    if (!peer || peer.state !== 'connected' || peer.socketId !== socketId) {
      throw new SignalingDomainError('NOT_IN_ROOM', 'Active peer session not found in room');
    }

    peer.touch();
    return peer;
  }

  resolveTargetPeer(
    roomSlug: string,
    fromPeerId: string,
    targetPeerId: string,
  ): PeerSessionMachine {
    if (fromPeerId === targetPeerId) {
      throw new SignalingDomainError('INVALID_TARGET', 'Cannot send peer signaling to yourself');
    }

    const room = this.rooms.get(roomSlug);
    const target = room?.peersByPeerId.get(targetPeerId);
    if (!target || target.state !== 'connected') {
      throw new SignalingDomainError('INVALID_TARGET', 'Target peer is not connected in this room');
    }
    return target;
  }

  updateMuteState(
    socketId: string,
    roomSlug: string,
    audioMuted: boolean,
    videoMuted: boolean,
  ): PeerSessionMachine {
    const peer = this.assertJoinedPeer(socketId, roomSlug);
    peer.setMuteState(audioMuted, videoMuted);
    return peer;
  }

  setRoomLock(
    socketId: string,
    roomSlug: string,
    locked: boolean,
  ): { roomSlug: string; locked: boolean; byPeerId: string } {
    const peer = this.assertJoinedPeer(socketId, roomSlug);
    if (peer.role !== 'HOST') {
      throw new SignalingDomainError('FORBIDDEN', 'Only the host can lock or unlock the room');
    }

    const room = this.rooms.get(roomSlug);
    if (!room) {
      throw new SignalingDomainError('ROOM_NOT_FOUND', 'Room not found');
    }
    room.locked = locked;

    return {
      roomSlug: room.slug,
      locked,
      byPeerId: peer.peerId,
    };
  }

  kickPeer(socketId: string, roomSlug: string, targetPeerId: string): KickPeerResult {
    const hostPeer = this.assertJoinedPeer(socketId, roomSlug);
    if (hostPeer.role !== 'HOST') {
      throw new SignalingDomainError('FORBIDDEN', 'Only the host can kick participants');
    }
    if (hostPeer.peerId === targetPeerId) {
      throw new SignalingDomainError('INVALID_TARGET', 'Host cannot kick themselves');
    }

    const room = this.rooms.get(roomSlug);
    const target = room?.peersByPeerId.get(targetPeerId);
    if (!room || !target || target.state === 'closed') {
      throw new SignalingDomainError('INVALID_TARGET', 'Target peer is not in this room');
    }

    room.kickedKeys.add(target.participantKey);
    const targetSocketId = target.socketId;
    target.markClosed();
    this.removePeerFromRoom(room, target);

    const roomCleanedUp = this.cleanupRoomIfEmpty(room);

    return {
      roomSlug: room.slug,
      targetPeerId: target.peerId,
      targetSocketId,
      byPeerId: hostPeer.peerId,
      roomCleanedUp,
    };
  }

  leaveRoom(socketId: string, roomSlug: string): LeaveRoomResult {
    const peer = this.assertJoinedPeer(socketId, roomSlug);
    const room = this.rooms.get(roomSlug);
    if (!room) {
      throw new SignalingDomainError('ROOM_NOT_FOUND', 'Room not found');
    }

    peer.markClosed();
    this.removePeerFromRoom(room, peer);
    const roomCleanedUp = this.cleanupRoomIfEmpty(room);

    return {
      roomSlug: room.slug,
      peerId: peer.peerId,
      reason: 'left',
      roomCleanedUp,
    };
  }

  closeRoomRuntime(roomSlug: string): { socketIds: string[] } {
    const room = this.rooms.get(roomSlug);
    if (!room) {
      return { socketIds: [] };
    }

    const socketIds: string[] = [];
    for (const peer of [...room.peersByPeerId.values()]) {
      socketIds.push(peer.socketId);
      peer.markClosed();
      this.removePeerFromRoom(room, peer);
    }

    this.rooms.delete(room.slug);
    this.logger.log({ roomSlug: room.slug }, 'Closed signaling room runtime on REST close');
    return { socketIds };
  }

  handleDisconnect(socketId: string): { roomSlug: string; peerId: string } | null {
    const binding = this.socketToPeer.get(socketId);
    if (!binding) {
      return null;
    }

    this.socketToPeer.delete(socketId);
    const room = this.rooms.get(binding.roomSlug);
    const peer = room?.peersByPeerId.get(binding.peerId);
    if (!room || !peer || peer.socketId !== socketId || peer.state !== 'connected') {
      return null;
    }

    const graceMs = this.configService.get('SIGNALING_RECONNECT_GRACE_MS', { infer: true });
    peer.markReconnecting(graceMs);

    return {
      roomSlug: room.slug,
      peerId: peer.peerId,
    };
  }

  recoverSocket(socketId: string): { roomSlug: string; peerId: string } | null {
    for (const room of this.rooms.values()) {
      for (const peer of room.peersByPeerId.values()) {
        if (peer.socketId === socketId && peer.state === 'reconnecting') {
          peer.markConnected(socketId);
          this.socketToPeer.set(socketId, { roomSlug: room.slug, peerId: peer.peerId });
          this.logger.log(
            { roomSlug: room.slug, peerId: peer.peerId, socketId },
            'Recovered Socket.IO peer session',
          );
          return { roomSlug: room.slug, peerId: peer.peerId };
        }
      }
    }
    return null;
  }

  touchSocket(socketId: string): void {
    const binding = this.socketToPeer.get(socketId);
    if (!binding) {
      return;
    }
    const room = this.rooms.get(binding.roomSlug);
    const peer = room?.peersByPeerId.get(binding.peerId);
    if (peer && peer.state === 'connected' && peer.socketId === socketId) {
      peer.touch();
    }
  }

  sweepExpiredSessions(nowMs = Date.now()): ExpiredSessionCleanup[] {
    const sessionTtlMs = this.configService.get('SIGNALING_SESSION_TTL_MS', { infer: true });
    const cleaned: ExpiredSessionCleanup[] = [];

    for (const room of [...this.rooms.values()]) {
      for (const peer of [...room.peersByPeerId.values()]) {
        if (!peer.isExpired(sessionTtlMs, nowMs)) {
          continue;
        }

        const socketId = peer.socketId;
        peer.markClosed();
        this.removePeerFromRoom(room, peer);
        const roomCleanedUp = this.cleanupRoomIfEmpty(room);

        cleaned.push({
          roomSlug: room.slug,
          peerId: peer.peerId,
          socketId,
          roomCleanedUp,
        });
      }
    }

    return cleaned;
  }

  getActiveRoomCount(): number {
    return this.rooms.size;
  }

  getActivePeerCount(): number {
    let total = 0;
    for (const room of this.rooms.values()) {
      total += room.peersByPeerId.size;
    }
    return total;
  }

  getRoomPeerCount(roomSlug: string): number {
    return this.rooms.get(roomSlug)?.peersByPeerId.size ?? 0;
  }

  private getOrCreateRoomRuntime(dbRoom: {
    id: string;
    slug: string;
    hostId: string;
  }): RoomRuntime {
    const existing = this.rooms.get(dbRoom.slug);
    if (existing) {
      return existing;
    }

    const created: RoomRuntime = {
      roomId: dbRoom.id,
      slug: dbRoom.slug,
      hostId: dbRoom.hostId,
      locked: false,
      kickedKeys: new Set(),
      peersByPeerId: new Map(),
      peerIdByParticipantKey: new Map(),
      chatHistory: [],
    };
    this.rooms.set(dbRoom.slug, created);
    return created;
  }

  private removePeerFromRoom(room: RoomRuntime, peer: PeerSessionMachine): void {
    room.peersByPeerId.delete(peer.peerId);
    if (room.peerIdByParticipantKey.get(peer.participantKey) === peer.peerId) {
      room.peerIdByParticipantKey.delete(peer.participantKey);
    }
    const mapped = this.socketToPeer.get(peer.socketId);
    if (mapped && mapped.peerId === peer.peerId) {
      this.socketToPeer.delete(peer.socketId);
    }
  }

  private cleanupRoomIfEmpty(room: RoomRuntime): boolean {
    if (room.peersByPeerId.size > 0) {
      return false;
    }
    this.rooms.delete(room.slug);
    this.logger.log({ roomSlug: room.slug }, 'Cleaned up empty signaling room');
    return true;
  }

  private listOtherPeers(room: RoomRuntime, excludePeerId: string): PeerInfo[] {
    const peers: PeerInfo[] = [];
    for (const peer of room.peersByPeerId.values()) {
      if (peer.peerId !== excludePeerId && peer.state !== 'closed') {
        peers.push(peer.toPeerInfo());
      }
    }
    return peers;
  }

  private computeParticipantKey(identity: HandshakeIdentity): string {
    if (identity.kind === 'user') {
      return `user:${identity.userId}`;
    }
    return `guest:${identity.jti}:${identity.guestName.toLowerCase()}`;
  }

  private async persistRoomMembership(
    roomId: string,
    userId: string,
    role: RoomRole,
  ): Promise<void> {
    await this.prisma.roomMember.upsert({
      where: { roomId_userId: { roomId, userId } },
      update: { role },
      create: { roomId, userId, role },
    });
  }

  private extractBearer(
    authToken: unknown,
    authHeader: string | string[] | undefined,
  ): string | null {
    if (typeof authToken === 'string' && authToken.trim().length > 0) {
      return authToken.trim().replace(/^Bearer\s+/i, '');
    }
    if (typeof authHeader === 'string' && authHeader.trim().length > 0) {
      const parts = authHeader.trim().split(' ');
      if (parts.length === 2 && parts[0]?.toLowerCase() === 'bearer' && parts[1]) {
        return parts[1];
      }
    }
    return null;
  }
}
