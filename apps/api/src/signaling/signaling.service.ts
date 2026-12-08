import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  type AdmissionStatus,
  type AssignableRoomRole,
  type ChatHistoryMessage,
  MAX_ROOM_PARTICIPANTS,
  ROOM_CHAT_HISTORY_LIMIT,
  type PeerInfo,
  type PeerLeaveReason,
  type RoomPermission,
  type RoomPermissions,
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

interface WaitingPeer {
  peerId: string;
  socketId: string;
  participantKey: string;
  displayName: string;
  guest: boolean;
  identity: HandshakeIdentity;
  joinedAtMs: number;
}

interface RoomRuntime {
  roomId: string;
  slug: string;
  hostId: string;
  locked: boolean;
  waitingRoomEnabled: boolean;
  chatPermission: RoomPermission;
  screenSharePermission: RoomPermission;
  expiresAtMs: number | null;
  blockedKeys: Set<string>;
  blocksLoaded: boolean;
  peersByPeerId: Map<string, PeerSessionMachine>;
  peerIdByParticipantKey: Map<string, string>;
  waitingByPeerId: Map<string, WaitingPeer>;
  waitingByParticipantKey: Map<string, string>;
  chatHistory: ChatHistoryMessage[];
}

export interface JoinRoomResult {
  roomSlug: string;
  self: PeerInfo;
  peers: PeerInfo[];
  locked: boolean;
  reconnected: boolean;
  admission: AdmissionStatus;
  waitingRoomEnabled: boolean;
  waitingPeers: PeerInfo[];
  chatHistory: ChatHistoryMessage[];
  permissions: RoomPermissions;
  supersededSocketId?: string;
}

export interface AdmitPeerResult {
  roomSlug: string;
  admitted: JoinRoomResult;
  admittedSocketId: string;
  waitingPeers: PeerInfo[];
}

export interface DenyPeerResult {
  roomSlug: string;
  targetPeerId: string;
  targetSocketId: string;
  waitingPeers: PeerInfo[];
}

export interface AdmitAllResult {
  roomSlug: string;
  admitted: AdmitPeerResult[];
  waitingPeers: PeerInfo[];
}

export interface LeaveRoomResult {
  roomSlug: string;
  peerId: string;
  reason: PeerLeaveReason;
  roomCleanedUp: boolean;
  wasWaiting: boolean;
}

export interface KickPeerResult {
  roomSlug: string;
  targetPeerId: string;
  targetSocketId: string;
  byPeerId: string;
  roomCleanedUp: boolean;
}

export interface SetRoleResult {
  roomSlug: string;
  targetPeerId: string;
  targetSocketId: string;
  role: AssignableRoomRole;
  byPeerId: string;
}

export interface MuteRequestResult {
  roomSlug: string;
  targetPeerId: string;
  targetSocketId: string;
  byPeerId: string;
  byName: string;
}

export interface MuteResponseResult {
  roomSlug: string;
  targetPeerId: string;
  accepted: boolean;
}

export interface SetPermissionsResult {
  roomSlug: string;
  chat: RoomPermission;
  screenShare: RoomPermission;
  byPeerId: string;
}

export interface ExpiredSessionCleanup {
  roomSlug: string;
  peerId: string;
  socketId: string;
  roomCleanedUp: boolean;
}

export interface ExpiredRoomCleanup {
  roomSlug: string;
  socketIds: string[];
  closedAt: string;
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
        waitingRoomEnabled: true,
        locked: true,
        chatPermission: true,
        screenSharePermission: true,
        expiresAt: true,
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

    if (dbRoom.expiresAt !== null && dbRoom.expiresAt.getTime() <= Date.now()) {
      throw new SignalingDomainError('ROOM_CLOSED', 'Room has expired');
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
    room.waitingRoomEnabled = dbRoom.waitingRoomEnabled;
    room.locked = dbRoom.locked;
    room.expiresAtMs = dbRoom.expiresAt ? dbRoom.expiresAt.getTime() : null;
    room.chatPermission = dbRoom.chatPermission;
    room.screenSharePermission = dbRoom.screenSharePermission;
    await this.ensureBlocksLoaded(room);
    const participantKey = this.computeParticipantKey(identity);

    if (this.isIdentityBlocked(room, identity)) {
      throw new SignalingDomainError('KICKED', 'You have been removed from this room');
    }

    const role: RoomRole = await this.resolveJoinRole(room, identity);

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

      return this.toJoinResult(room, existingPeer, {
        reconnected: wasReconnecting,
        ...(previousSocketId !== socketId && !wasReconnecting
          ? { supersededSocketId: previousSocketId }
          : {}),
      });
    }

    const existingWaitingId = room.waitingByParticipantKey.get(participantKey);
    const existingWaiting = existingWaitingId
      ? room.waitingByPeerId.get(existingWaitingId)
      : undefined;
    if (existingWaiting) {
      const previousSocketId = existingWaiting.socketId;
      existingWaiting.socketId = socketId;
      if (previousSocketId !== socketId) {
        this.socketToPeer.delete(previousSocketId);
      }
      this.socketToPeer.set(socketId, { roomSlug: room.slug, peerId: existingWaiting.peerId });
      return {
        roomSlug: room.slug,
        self: this.waitingToPeerInfo(existingWaiting),
        peers: [],
        locked: room.locked,
        reconnected: false,
        admission: 'waiting',
        waitingRoomEnabled: room.waitingRoomEnabled,
        waitingPeers: [],
        chatHistory: [],
        permissions: this.roomPermissions(room),
        ...(previousSocketId !== socketId ? { supersededSocketId: previousSocketId } : {}),
      };
    }

    if (room.locked && role !== 'HOST') {
      throw new SignalingDomainError('ROOM_LOCKED', 'Room is currently locked by the host');
    }

    const mustWait = room.waitingRoomEnabled && !this.isStaffRole(role);
    if (mustWait) {
      await this.consumeGuestInvite(room, identity);
      const waiting = this.addWaitingPeer(room, socketId, identity, participantKey);
      return {
        roomSlug: room.slug,
        self: this.waitingToPeerInfo(waiting),
        peers: [],
        locked: room.locked,
        reconnected: false,
        admission: 'waiting',
        waitingRoomEnabled: true,
        waitingPeers: [],
        chatHistory: [],
        permissions: this.roomPermissions(room),
      };
    }

    if (room.peersByPeerId.size >= MAX_ROOM_PARTICIPANTS) {
      throw new SignalingDomainError(
        'ROOM_FULL',
        `Room participant limit (${String(MAX_ROOM_PARTICIPANTS)}) reached`,
      );
    }

    await this.consumeGuestInvite(room, identity);
    const session = this.admitIdentityToRoom(room, socketId, identity, participantKey, role);
    if (identity.kind === 'user') {
      await this.persistRoomMembership(dbRoom.id, identity.userId, role);
    }

    return this.toJoinResult(room, session, { reconnected: false });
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
    if (room.chatPermission === 'STAFF' && !this.isStaffRole(peer.role)) {
      throw new SignalingDomainError(
        'FORBIDDEN',
        'Only the host and moderators can send chat messages',
      );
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

  async setRoomLock(
    socketId: string,
    roomSlug: string,
    locked: boolean,
  ): Promise<{ roomSlug: string; locked: boolean; byPeerId: string }> {
    const peer = this.assertJoinedPeer(socketId, roomSlug);
    if (peer.role !== 'HOST') {
      throw new SignalingDomainError('FORBIDDEN', 'Only the host can lock or unlock the room');
    }

    const room = this.rooms.get(roomSlug);
    if (!room) {
      throw new SignalingDomainError('ROOM_NOT_FOUND', 'Room not found');
    }
    room.locked = locked;
    await this.prisma.room.update({
      where: { id: room.roomId },
      data: { locked },
    });
    this.logAudit(room, peer, locked ? 'room.locked' : 'room.unlocked', { locked });

    return {
      roomSlug: room.slug,
      locked,
      byPeerId: peer.peerId,
    };
  }

  async kickPeer(
    socketId: string,
    roomSlug: string,
    targetPeerId: string,
  ): Promise<KickPeerResult> {
    const actor = this.assertStaffPeer(socketId, roomSlug);
    if (actor.peerId === targetPeerId) {
      throw new SignalingDomainError('INVALID_TARGET', 'You cannot remove yourself');
    }

    const room = this.rooms.get(roomSlug);
    const target = room?.peersByPeerId.get(targetPeerId);
    if (!room || !target || target.state === 'closed') {
      throw new SignalingDomainError('INVALID_TARGET', 'Target peer is not in this room');
    }

    if (target.role === 'HOST') {
      throw new SignalingDomainError('FORBIDDEN', 'The host cannot be removed');
    }
    if (actor.role === 'MODERATOR' && target.role !== 'PARTICIPANT') {
      throw new SignalingDomainError('FORBIDDEN', 'Moderators can only remove participants');
    }

    const blockKey = this.blockKeyFromParticipantKey(target.participantKey);
    room.blockedKeys.add(blockKey);
    await this.persistBlock(room.roomId, blockKey);

    const targetSocketId = target.socketId;
    const targetName = target.displayName;
    const targetRole = target.role;
    target.markClosed();
    this.removePeerFromRoom(room, target);

    const roomCleanedUp = this.cleanupRoomIfEmpty(room);
    this.logAudit(room, actor, 'participant.kicked', {
      targetPeerId: target.peerId,
      targetName,
      targetRole,
      blocked: true,
    });

    return {
      roomSlug: room.slug,
      targetPeerId: target.peerId,
      targetSocketId,
      byPeerId: actor.peerId,
      roomCleanedUp,
    };
  }

  async setParticipantRole(
    socketId: string,
    roomSlug: string,
    targetPeerId: string,
    role: AssignableRoomRole,
  ): Promise<SetRoleResult> {
    const actor = this.assertJoinedPeer(socketId, roomSlug);
    if (actor.role !== 'HOST') {
      throw new SignalingDomainError('FORBIDDEN', 'Only the host can change participant roles');
    }

    const room = this.rooms.get(roomSlug);
    if (!room) {
      throw new SignalingDomainError('ROOM_NOT_FOUND', 'Room not found');
    }
    const target = room.peersByPeerId.get(targetPeerId);
    if (!target || target.state === 'closed') {
      throw new SignalingDomainError('INVALID_TARGET', 'Target peer is not in this room');
    }
    if (target.role === 'HOST') {
      throw new SignalingDomainError('FORBIDDEN', 'The host role cannot be changed');
    }

    const fromRole = target.role;
    target.setRole(role);
    const userId = this.userIdFromParticipantKey(target.participantKey);
    if (userId) {
      await this.persistRoomMembership(room.roomId, userId, role);
    }
    this.logAudit(room, actor, 'participant.role_changed', {
      targetPeerId: target.peerId,
      targetName: target.displayName,
      fromRole,
      toRole: role,
    });

    return {
      roomSlug: room.slug,
      targetPeerId: target.peerId,
      targetSocketId: target.socketId,
      role,
      byPeerId: actor.peerId,
    };
  }

  requestMute(socketId: string, roomSlug: string, targetPeerId: string): MuteRequestResult {
    const actor = this.assertStaffPeer(socketId, roomSlug);
    if (actor.peerId === targetPeerId) {
      throw new SignalingDomainError('INVALID_TARGET', 'You cannot request a mute from yourself');
    }

    const room = this.rooms.get(roomSlug);
    const target = room?.peersByPeerId.get(targetPeerId);
    if (!room || !target || target.state !== 'connected') {
      throw new SignalingDomainError('INVALID_TARGET', 'Target peer is not connected in this room');
    }
    if (target.role === 'HOST') {
      throw new SignalingDomainError('FORBIDDEN', 'The host cannot be asked to mute');
    }
    if (actor.role === 'MODERATOR' && target.role !== 'PARTICIPANT') {
      throw new SignalingDomainError(
        'FORBIDDEN',
        'Moderators can only request mutes from participants',
      );
    }

    return {
      roomSlug: room.slug,
      targetPeerId: target.peerId,
      targetSocketId: target.socketId,
      byPeerId: actor.peerId,
      byName: actor.displayName,
    };
  }

  respondToMute(socketId: string, roomSlug: string, accepted: boolean): MuteResponseResult {
    const peer = this.assertJoinedPeer(socketId, roomSlug);
    const room = this.rooms.get(roomSlug);
    if (!room) {
      throw new SignalingDomainError('ROOM_NOT_FOUND', 'Room not found');
    }
    return { roomSlug: room.slug, targetPeerId: peer.peerId, accepted };
  }

  async setRoomPermissions(
    socketId: string,
    roomSlug: string,
    chat: RoomPermission,
    screenShare: RoomPermission,
  ): Promise<SetPermissionsResult> {
    const peer = this.assertJoinedPeer(socketId, roomSlug);
    if (peer.role !== 'HOST') {
      throw new SignalingDomainError('FORBIDDEN', 'Only the host can change room permissions');
    }
    const room = this.rooms.get(roomSlug);
    if (!room) {
      throw new SignalingDomainError('ROOM_NOT_FOUND', 'Room not found');
    }

    room.chatPermission = chat;
    room.screenSharePermission = screenShare;
    await this.prisma.room.update({
      where: { id: room.roomId },
      data: { chatPermission: chat, screenSharePermission: screenShare },
    });
    this.logAudit(room, peer, 'permissions.changed', { chat, screenShare });

    return { roomSlug: room.slug, chat, screenShare, byPeerId: peer.peerId };
  }

  getRoomPermissions(roomSlug: string): RoomPermissions {
    const room = this.rooms.get(roomSlug);
    return {
      chat: room?.chatPermission ?? 'EVERYONE',
      screenShare: room?.screenSharePermission ?? 'EVERYONE',
    };
  }

  setScreenShareState(
    socketId: string,
    roomSlug: string,
    sharing: boolean,
  ): { roomSlug: string; peerId: string; sharing: boolean } {
    const peer = this.assertJoinedPeer(socketId, roomSlug);
    const room = this.rooms.get(roomSlug);
    if (!room) {
      throw new SignalingDomainError('ROOM_NOT_FOUND', 'Room not found');
    }
    if (room.screenSharePermission === 'STAFF' && !this.isStaffRole(peer.role)) {
      throw new SignalingDomainError(
        'FORBIDDEN',
        'Only the host and moderators can share their screen',
      );
    }
    return { roomSlug: room.slug, peerId: peer.peerId, sharing };
  }

  setHandRaised(
    socketId: string,
    roomSlug: string,
    raised: boolean,
  ): { roomSlug: string; peerId: string; raised: boolean } {
    const peer = this.assertJoinedPeer(socketId, roomSlug);
    const room = this.rooms.get(roomSlug);
    if (!room) {
      throw new SignalingDomainError('ROOM_NOT_FOUND', 'Room not found');
    }
    return { roomSlug: room.slug, peerId: peer.peerId, raised };
  }

  leaveRoom(socketId: string, roomSlug: string): LeaveRoomResult {
    const room = this.rooms.get(roomSlug);
    const binding = this.socketToPeer.get(socketId);
    if (!room || !binding || binding.roomSlug !== roomSlug) {
      throw new SignalingDomainError('NOT_IN_ROOM', 'You must join this room before signaling');
    }

    const waiting = room.waitingByPeerId.get(binding.peerId);
    if (waiting && waiting.socketId === socketId) {
      this.removeWaitingPeer(room, waiting);
      const roomCleanedUp = this.cleanupRoomIfEmpty(room);
      return {
        roomSlug: room.slug,
        peerId: waiting.peerId,
        reason: 'left',
        roomCleanedUp,
        wasWaiting: true,
      };
    }

    const peer = this.assertJoinedPeer(socketId, roomSlug);
    peer.markClosed();
    this.removePeerFromRoom(room, peer);
    const roomCleanedUp = this.cleanupRoomIfEmpty(room);

    return {
      roomSlug: room.slug,
      peerId: peer.peerId,
      reason: 'left',
      roomCleanedUp,
      wasWaiting: false,
    };
  }

  closeRoomRuntime(roomSlug: string): { socketIds: string[] } {
    const room = this.rooms.get(roomSlug);
    if (!room) {
      return { socketIds: [] };
    }

    const socketIds: string[] = [];
    for (const waiting of [...room.waitingByPeerId.values()]) {
      socketIds.push(waiting.socketId);
      this.removeWaitingPeer(room, waiting);
    }
    for (const peer of [...room.peersByPeerId.values()]) {
      socketIds.push(peer.socketId);
      peer.markClosed();
      this.removePeerFromRoom(room, peer);
    }

    this.rooms.delete(room.slug);
    this.logger.log({ roomSlug: room.slug }, 'Closed signaling room runtime on REST close');
    return { socketIds };
  }

  handleDisconnect(
    socketId: string,
  ): { roomSlug: string; peerId: string; waitingLeft?: boolean } | null {
    const binding = this.socketToPeer.get(socketId);
    if (!binding) {
      return null;
    }

    this.socketToPeer.delete(socketId);
    const room = this.rooms.get(binding.roomSlug);
    if (!room) {
      return null;
    }

    const waiting = room.waitingByPeerId.get(binding.peerId);
    if (waiting && waiting.socketId === socketId) {
      this.removeWaitingPeer(room, waiting);
      this.cleanupRoomIfEmpty(room);
      return { roomSlug: room.slug, peerId: waiting.peerId, waitingLeft: true };
    }

    const peer = room.peersByPeerId.get(binding.peerId);
    if (!peer || peer.socketId !== socketId || peer.state !== 'connected') {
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

  async sweepExpiredRooms(nowMs = Date.now()): Promise<ExpiredRoomCleanup[]> {
    const cleaned: ExpiredRoomCleanup[] = [];

    for (const room of [...this.rooms.values()]) {
      if (room.expiresAtMs === null || room.expiresAtMs > nowMs) {
        continue;
      }

      const socketIds: string[] = [];
      for (const waiting of [...room.waitingByPeerId.values()]) {
        socketIds.push(waiting.socketId);
        this.removeWaitingPeer(room, waiting);
      }
      for (const peer of [...room.peersByPeerId.values()]) {
        socketIds.push(peer.socketId);
        peer.markClosed();
        this.removePeerFromRoom(room, peer);
      }
      this.rooms.delete(room.slug);

      const closedAt = new Date(nowMs);
      const closedRoom = await this.prisma.room.update({
        where: { id: room.roomId },
        data: { status: 'CLOSED', closedAt },
      });
      await this.prisma.meetingHistory.upsert({
        where: { roomId: room.roomId },
        update: {},
        create: {
          roomId: room.roomId,
          startedAt: closedRoom.createdAt,
          endedAt: closedAt,
          durationSeconds: Math.max(
            0,
            Math.round((closedAt.getTime() - closedRoom.createdAt.getTime()) / 1000),
          ),
        },
      });

      this.logger.log({ roomSlug: room.slug }, 'Evicted expired signaling room');
      cleaned.push({ roomSlug: room.slug, socketIds, closedAt: closedAt.toISOString() });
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

  listStaffSocketIds(roomSlug: string): string[] {
    const room = this.rooms.get(roomSlug);
    if (!room) {
      return [];
    }
    const ids: string[] = [];
    for (const peer of room.peersByPeerId.values()) {
      if (peer.state === 'connected' && this.isStaffRole(peer.role)) {
        ids.push(peer.socketId);
      }
    }
    return ids;
  }

  listWaitingPeers(roomSlug: string): PeerInfo[] {
    const room = this.rooms.get(roomSlug);
    if (!room) {
      return [];
    }
    return this.waitingPeerInfos(room);
  }

  isWaitingRoomEnabled(roomSlug: string): boolean {
    return this.rooms.get(roomSlug)?.waitingRoomEnabled === true;
  }

  async setWaitingRoomEnabled(
    socketId: string,
    roomSlug: string,
    enabled: boolean,
  ): Promise<{ roomSlug: string; enabled: boolean; admitted: AdmitPeerResult[] }> {
    const peer = this.assertJoinedPeer(socketId, roomSlug);
    if (peer.role !== 'HOST') {
      throw new SignalingDomainError('FORBIDDEN', 'Only the host can change waiting room settings');
    }
    const room = this.rooms.get(roomSlug);
    if (!room) {
      throw new SignalingDomainError('ROOM_NOT_FOUND', 'Room not found');
    }

    room.waitingRoomEnabled = enabled;
    await this.prisma.room.update({
      where: { id: room.roomId },
      data: { waitingRoomEnabled: enabled },
    });
    this.logAudit(room, peer, 'waiting_room.toggled', { enabled });

    const admitted: AdmitPeerResult[] = [];
    if (!enabled) {
      for (const waiting of [...room.waitingByPeerId.values()]) {
        if (room.peersByPeerId.size >= MAX_ROOM_PARTICIPANTS) {
          break;
        }
        const admittedSocketId = waiting.socketId;
        const joinResult = await this.promoteWaitingPeer(room, waiting);
        admitted.push({
          roomSlug: room.slug,
          admitted: joinResult,
          admittedSocketId,
          waitingPeers: [],
        });
      }
    }

    return { roomSlug: room.slug, enabled, admitted };
  }

  async admitPeer(
    socketId: string,
    roomSlug: string,
    targetPeerId: string,
  ): Promise<AdmitPeerResult> {
    const actor = this.assertStaffPeer(socketId, roomSlug);
    const room = this.rooms.get(roomSlug);
    const waiting = room?.waitingByPeerId.get(targetPeerId);
    if (!room || !waiting) {
      throw new SignalingDomainError('INVALID_TARGET', 'Waiting participant not found');
    }
    if (room.peersByPeerId.size >= MAX_ROOM_PARTICIPANTS) {
      throw new SignalingDomainError(
        'ROOM_FULL',
        `Room participant limit (${String(MAX_ROOM_PARTICIPANTS)}) reached`,
      );
    }

    const admittedSocketId = waiting.socketId;
    const admittedName = waiting.displayName;
    const admitted = await this.promoteWaitingPeer(room, waiting);
    this.logAudit(room, actor, 'participant.admitted', {
      targetPeerId: admitted.self.peerId,
      targetName: admittedName,
    });
    return {
      roomSlug: room.slug,
      admitted,
      admittedSocketId,
      waitingPeers: this.waitingPeerInfos(room),
    };
  }

  denyPeer(socketId: string, roomSlug: string, targetPeerId: string): DenyPeerResult {
    const actor = this.assertStaffPeer(socketId, roomSlug);
    const room = this.rooms.get(roomSlug);
    const waiting = room?.waitingByPeerId.get(targetPeerId);
    if (!room || !waiting) {
      throw new SignalingDomainError('INVALID_TARGET', 'Waiting participant not found');
    }

    this.removeWaitingPeer(room, waiting);
    this.cleanupRoomIfEmpty(room);
    this.logAudit(room, actor, 'participant.denied', {
      targetPeerId: waiting.peerId,
      targetName: waiting.displayName,
    });
    return {
      roomSlug: room.slug,
      targetPeerId: waiting.peerId,
      targetSocketId: waiting.socketId,
      waitingPeers: this.waitingPeerInfos(room),
    };
  }

  async admitAll(socketId: string, roomSlug: string): Promise<AdmitAllResult> {
    const actor = this.assertStaffPeer(socketId, roomSlug);
    const room = this.rooms.get(roomSlug);
    if (!room) {
      throw new SignalingDomainError('ROOM_NOT_FOUND', 'Room not found');
    }

    const admitted: AdmitPeerResult[] = [];
    for (const waiting of [...room.waitingByPeerId.values()]) {
      if (room.peersByPeerId.size >= MAX_ROOM_PARTICIPANTS) {
        break;
      }
      const admittedSocketId = waiting.socketId;
      const joinResult = await this.promoteWaitingPeer(room, waiting);
      admitted.push({
        roomSlug: room.slug,
        admitted: joinResult,
        admittedSocketId,
        waitingPeers: [],
      });
    }
    if (admitted.length > 0) {
      this.logAudit(room, actor, 'participants.admitted_all', { count: admitted.length });
    }

    return {
      roomSlug: room.slug,
      admitted,
      waitingPeers: this.waitingPeerInfos(room),
    };
  }

  private getOrCreateRoomRuntime(dbRoom: {
    id: string;
    slug: string;
    hostId: string;
    waitingRoomEnabled?: boolean;
    locked?: boolean;
    chatPermission?: RoomPermission;
    screenSharePermission?: RoomPermission;
    expiresAt?: Date | null;
  }): RoomRuntime {
    const existing = this.rooms.get(dbRoom.slug);
    if (existing) {
      return existing;
    }

    const created: RoomRuntime = {
      roomId: dbRoom.id,
      slug: dbRoom.slug,
      hostId: dbRoom.hostId,
      locked: dbRoom.locked === true,
      waitingRoomEnabled: dbRoom.waitingRoomEnabled === true,
      chatPermission: dbRoom.chatPermission ?? 'EVERYONE',
      screenSharePermission: dbRoom.screenSharePermission ?? 'EVERYONE',
      expiresAtMs: dbRoom.expiresAt ? dbRoom.expiresAt.getTime() : null,
      blockedKeys: new Set(),
      blocksLoaded: false,
      peersByPeerId: new Map(),
      peerIdByParticipantKey: new Map(),
      waitingByPeerId: new Map(),
      waitingByParticipantKey: new Map(),
      chatHistory: [],
    };
    this.rooms.set(dbRoom.slug, created);
    return created;
  }

  private async resolveJoinRole(room: RoomRuntime, identity: HandshakeIdentity): Promise<RoomRole> {
    if (identity.kind === 'guest') {
      return 'PARTICIPANT';
    }
    if (identity.userId === room.hostId) {
      return 'HOST';
    }
    const membership = await this.prisma.roomMember.findUnique({
      where: { roomId_userId: { roomId: room.roomId, userId: identity.userId } },
      select: { role: true },
    });
    return membership?.role === 'MODERATOR' ? 'MODERATOR' : 'PARTICIPANT';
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
    if (room.peersByPeerId.size > 0 || room.waitingByPeerId.size > 0) {
      return false;
    }
    this.rooms.delete(room.slug);
    this.logger.log({ roomSlug: room.slug }, 'Cleaned up empty signaling room');
    return true;
  }

  private isStaffRole(role: RoomRole): boolean {
    return role === 'HOST' || role === 'MODERATOR';
  }

  private logAudit(
    room: RoomRuntime,
    actor: PeerSessionMachine,
    action: string,
    details: Record<string, unknown> = {},
  ): void {
    const actorId = this.userIdFromParticipantKey(actor.participantKey);
    try {
      void this.prisma.auditLog
        .create({
          data: {
            roomId: room.roomId,
            actorId,
            action,
            details: {
              actorName: actor.displayName,
              actorRole: actor.role,
              ...details,
            },
          },
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.warn(
            { roomSlug: room.slug, action, message },
            'Failed to write audit log entry',
          );
        });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn({ roomSlug: room.slug, action, message }, 'Failed to write audit log entry');
    }
  }

  private assertStaffPeer(socketId: string, roomSlug: string): PeerSessionMachine {
    const peer = this.assertJoinedPeer(socketId, roomSlug);
    if (!this.isStaffRole(peer.role)) {
      throw new SignalingDomainError(
        'FORBIDDEN',
        'Only the host or a moderator can perform this action',
      );
    }
    return peer;
  }

  private addWaitingPeer(
    room: RoomRuntime,
    socketId: string,
    identity: HandshakeIdentity,
    participantKey: string,
  ): WaitingPeer {
    const waiting: WaitingPeer = {
      peerId: `wait_${randomUUID().slice(0, 12)}`,
      socketId,
      participantKey,
      displayName: identity.kind === 'user' ? identity.displayName : identity.guestName,
      guest: identity.kind === 'guest',
      identity,
      joinedAtMs: Date.now(),
    };
    room.waitingByPeerId.set(waiting.peerId, waiting);
    room.waitingByParticipantKey.set(participantKey, waiting.peerId);
    this.socketToPeer.set(socketId, { roomSlug: room.slug, peerId: waiting.peerId });
    return waiting;
  }

  private removeWaitingPeer(room: RoomRuntime, waiting: WaitingPeer): void {
    room.waitingByPeerId.delete(waiting.peerId);
    if (room.waitingByParticipantKey.get(waiting.participantKey) === waiting.peerId) {
      room.waitingByParticipantKey.delete(waiting.participantKey);
    }
    const mapped = this.socketToPeer.get(waiting.socketId);
    if (mapped && mapped.peerId === waiting.peerId) {
      this.socketToPeer.delete(waiting.socketId);
    }
  }

  private waitingToPeerInfo(waiting: WaitingPeer): PeerInfo {
    return {
      peerId: waiting.peerId,
      displayName: waiting.displayName,
      role: 'PARTICIPANT',
      guest: waiting.guest,
      audioMuted: false,
      videoMuted: false,
      state: 'waiting',
    };
  }

  private waitingPeerInfos(room: RoomRuntime): PeerInfo[] {
    return [...room.waitingByPeerId.values()]
      .sort((a, b) => a.joinedAtMs - b.joinedAtMs)
      .map((waiting) => this.waitingToPeerInfo(waiting));
  }

  private admitIdentityToRoom(
    room: RoomRuntime,
    socketId: string,
    identity: HandshakeIdentity,
    participantKey: string,
    role: RoomRole,
  ): PeerSessionMachine {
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
    return session;
  }

  private async promoteWaitingPeer(
    room: RoomRuntime,
    waiting: WaitingPeer,
  ): Promise<JoinRoomResult> {
    const role: RoomRole =
      waiting.identity.kind === 'user' && waiting.identity.userId === room.hostId
        ? 'HOST'
        : 'PARTICIPANT';
    const socketId = waiting.socketId;
    const identity = waiting.identity;
    const participantKey = waiting.participantKey;
    this.removeWaitingPeer(room, waiting);
    const session = this.admitIdentityToRoom(room, socketId, identity, participantKey, role);
    if (identity.kind === 'user') {
      await this.persistRoomMembership(room.roomId, identity.userId, role);
    }
    return this.toJoinResult(room, session, { reconnected: false });
  }

  private toJoinResult(
    room: RoomRuntime,
    peer: PeerSessionMachine,
    extras: { reconnected: boolean; supersededSocketId?: string },
  ): JoinRoomResult {
    return {
      roomSlug: room.slug,
      self: peer.toPeerInfo(),
      peers: this.listOtherPeers(room, peer.peerId),
      locked: room.locked,
      reconnected: extras.reconnected,
      admission: 'admitted',
      waitingRoomEnabled: room.waitingRoomEnabled,
      waitingPeers: this.isStaffRole(peer.role) ? this.waitingPeerInfos(room) : [],
      chatHistory: [...room.chatHistory],
      permissions: this.roomPermissions(room),
      ...(extras.supersededSocketId ? { supersededSocketId: extras.supersededSocketId } : {}),
    };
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

  private userIdFromParticipantKey(participantKey: string): string | null {
    return participantKey.startsWith('user:') ? participantKey.slice('user:'.length) : null;
  }

  private roomPermissions(room: RoomRuntime): RoomPermissions {
    return { chat: room.chatPermission, screenShare: room.screenSharePermission };
  }

  private blockKeysForIdentity(identity: HandshakeIdentity): string[] {
    return identity.kind === 'user' ? [`user:${identity.userId}`] : [`jti:${identity.jti}`];
  }

  private isIdentityBlocked(room: RoomRuntime, identity: HandshakeIdentity): boolean {
    return this.blockKeysForIdentity(identity).some((key) => room.blockedKeys.has(key));
  }

  private blockKeyFromParticipantKey(participantKey: string): string {
    if (participantKey.startsWith('user:')) {
      return participantKey;
    }
    const rest = participantKey.slice('guest:'.length);
    const sep = rest.indexOf(':');
    const jti = sep >= 0 ? rest.slice(0, sep) : rest;
    return `jti:${jti}`;
  }

  private async ensureBlocksLoaded(room: RoomRuntime): Promise<void> {
    if (room.blocksLoaded) {
      return;
    }
    const blocks = await this.prisma.roomBlock.findMany({
      where: { roomId: room.roomId },
      select: { userId: true, inviteJti: true },
    });
    for (const block of blocks) {
      if (block.userId) {
        room.blockedKeys.add(`user:${block.userId}`);
      }
      if (block.inviteJti) {
        room.blockedKeys.add(`jti:${block.inviteJti}`);
      }
    }
    room.blocksLoaded = true;
  }

  private async persistBlock(roomId: string, blockKey: string): Promise<void> {
    if (blockKey.startsWith('user:')) {
      const userId = blockKey.slice('user:'.length);
      await this.prisma.roomBlock.upsert({
        where: { roomId_userId: { roomId, userId } },
        update: {},
        create: { roomId, userId },
      });
      return;
    }
    if (blockKey.startsWith('jti:')) {
      const inviteJti = blockKey.slice('jti:'.length);
      await this.prisma.roomBlock.upsert({
        where: { roomId_inviteJti: { roomId, inviteJti } },
        update: {},
        create: { roomId, inviteJti },
      });
    }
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

  private async consumeGuestInvite(room: RoomRuntime, identity: HandshakeIdentity): Promise<void> {
    if (identity.kind !== 'guest') {
      return;
    }
    const invite = await this.prisma.roomInvite.findUnique({ where: { jti: identity.jti } });
    if (!invite) {
      // Invites minted before usage tracking (or otherwise unknown) remain unlimited.
      return;
    }
    if (invite.roomId !== room.roomId) {
      throw new SignalingDomainError('UNAUTHORIZED', 'Guest invite token does not match this room');
    }
    if (invite.maxUses !== null && invite.uses >= invite.maxUses) {
      throw new SignalingDomainError(
        'INVITE_EXHAUSTED',
        'This invite link has reached its maximum number of uses',
      );
    }
    await this.prisma.roomInvite.update({
      where: { jti: identity.jti },
      data: { uses: { increment: 1 } },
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
