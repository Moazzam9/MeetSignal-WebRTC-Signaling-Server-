import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  AuditLogEntry,
  MeetingHistoryEntry,
  RoomInviteResponse,
  RoomJoinInfo,
  RoomJoinResponse,
  RoomRole,
  RoomStatus,
  RoomSummary,
} from '@meetsignal/shared';
import { randomBytes } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/auth.constants';
import { InviteTokenService } from '../auth/invite-token.service';
import { hashSecret, verifySecret } from '../common/password.util';
import { RateLimitService } from '../common/rate-limit.service';
import type { EnvConfig } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { SignalingGateway } from '../signaling/signaling.gateway';
import type { CreateInviteDto } from './dto/create-invite.dto';
import type { CreateRoomDto } from './dto/create-room.dto';
import type { JoinRoomDto } from './dto/join-room.dto';

@Injectable()
export class RoomsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RoomsService.name);
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly inviteTokenService: InviteTokenService,
    private readonly configService: ConfigService<EnvConfig, true>,
    private readonly rateLimitService: RateLimitService,
    @Optional() private readonly signalingGateway?: SignalingGateway,
  ) {}

  onModuleInit() {
    const intervalMs = this.configService.get('ROOM_CLEANUP_INTERVAL_MS', { infer: true });
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredRooms().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Expired room cleanup failed: ${message}`);
      });
    }, intervalMs);
  }

  onModuleDestroy() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  /**
   * Closes visitor-created rooms whose TTL has expired. Seeded rooms are never
   * closed here. Any peers still in the room are evicted through the signaling
   * gateway (which emits `room-closed`).
   */
  async cleanupExpiredRooms(): Promise<{ closed: number }> {
    const now = new Date();
    const expired = await this.prisma.room.findMany({
      where: { status: 'OPEN', isSeeded: false, expiresAt: { lte: now } },
    });

    if (expired.length === 0) {
      return { closed: 0 };
    }

    const closedAt = new Date();
    const closed = await this.prisma.room.updateMany({
      where: {
        id: { in: expired.map((r) => r.id) },
        status: 'OPEN',
      },
      data: { status: 'CLOSED', closedAt },
    });

    for (const room of expired) {
      await this.recordMeetingHistory(room.id, room.createdAt, closedAt);
      await this.signalingGateway?.evictRoomOnClose(room.slug, closedAt.toISOString());
    }

    this.logger.log(
      `Closed ${String(closed.count)} expired visitor room(s): ${expired
        .map((r) => r.slug)
        .join(', ')}`,
    );
    return { closed: closed.count };
  }

  async createRoom(user: AuthenticatedUser, dto: CreateRoomDto): Promise<RoomSummary> {
    this.assertWithinRateLimit(user.id);

    const maxRoomsPerUser = this.configService.get('MAX_ROOMS_PER_USER', { infer: true });
    const ownedRooms = await this.prisma.room.count({
      where: { hostId: user.id, status: 'OPEN' },
    });
    if (ownedRooms >= maxRoomsPerUser) {
      throw new ForbiddenException(
        `You have reached the limit of ${String(maxRoomsPerUser)} active rooms. Close an existing room before creating a new one.`,
      );
    }

    const maxVisitorRooms = this.configService.get('MAX_TOTAL_VISITOR_ROOMS', { infer: true });
    const visitorRooms = await this.prisma.room.count({
      where: { isSeeded: false, status: 'OPEN' },
    });
    if (visitorRooms >= maxVisitorRooms) {
      throw new ForbiddenException(
        'The demo has reached its room limit right now. Please try again later once some rooms expire.',
      );
    }

    const passcodeHash = dto.passcode ? await hashSecret(dto.passcode) : null;
    const slug = this.generateSlug();
    const ttlSeconds = this.configService.get('VISITOR_ROOM_TTL_SECONDS', { infer: true });
    const expiresAt = new Date(Date.now() + (dto.expiresInSeconds ?? ttlSeconds) * 1000);

    const room = await this.prisma.room.create({
      data: {
        slug,
        title: dto.title,
        hostId: user.id,
        passcodeHash,
        waitingRoomEnabled: dto.waitingRoomEnabled === true,
        expiresAt,
        members: {
          create: {
            userId: user.id,
            role: 'HOST',
          },
        },
      },
      include: {
        host: {
          select: { displayName: true },
        },
      },
    });

    return {
      id: room.id,
      slug: room.slug,
      title: room.title,
      status: room.status,
      requiresPasscode: room.passcodeHash !== null,
      waitingRoomEnabled: room.waitingRoomEnabled,
      role: 'HOST',
      hostId: room.hostId,
      hostDisplayName: room.host.displayName,
      isSeeded: room.isSeeded,
      createdAt: room.createdAt.toISOString(),
      closedAt: room.closedAt ? room.closedAt.toISOString() : null,
      expiresAt: room.expiresAt ? room.expiresAt.toISOString() : null,
    };
  }

  async listMyRooms(userId: string): Promise<RoomSummary[]> {
    const rooms = await this.prisma.room.findMany({
      where: {
        OR: [{ hostId: userId }, { members: { some: { userId } } }],
      },
      include: {
        host: { select: { displayName: true } },
        members: { where: { userId }, select: { role: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return rooms.map((room) => {
      const role: RoomRole =
        room.hostId === userId ? 'HOST' : (room.members[0]?.role ?? 'PARTICIPANT');
      const expired = this.isRoomExpired(room);

      return {
        id: room.id,
        slug: room.slug,
        title: room.title,
        status: expired ? 'CLOSED' : room.status,
        requiresPasscode: room.passcodeHash !== null,
        waitingRoomEnabled: room.waitingRoomEnabled,
        role,
        hostId: room.hostId,
        hostDisplayName: room.host.displayName,
        isSeeded: room.isSeeded,
        createdAt: room.createdAt.toISOString(),
        closedAt: room.closedAt ? room.closedAt.toISOString() : null,
        expiresAt: room.expiresAt ? room.expiresAt.toISOString() : null,
      };
    });
  }

  async getJoinInfo(
    slug: string,
    callerUser: AuthenticatedUser | undefined,
    inviteToken: string | undefined,
  ): Promise<RoomJoinInfo> {
    let verifiedInviteRoomId: string | undefined;
    if (!callerUser) {
      if (!inviteToken) {
        throw new UnauthorizedException('Authentication or valid invite token required');
      }
      const verified = this.inviteTokenService.verifyInvite(inviteToken, slug);
      verifiedInviteRoomId = verified.rid;
    }

    const room = await this.prisma.room.findUnique({
      where: { slug },
      include: { host: { select: { displayName: true } } },
    });

    if (!room) {
      throw new NotFoundException('Room not found');
    }

    if (verifiedInviteRoomId !== undefined && verifiedInviteRoomId !== room.id) {
      throw new UnauthorizedException('Invite token does not match this room');
    }

    const callerRole: RoomRole =
      callerUser && room.hostId === callerUser.id ? 'HOST' : 'PARTICIPANT';
    const expired = this.isRoomExpired(room);

    return {
      id: room.id,
      slug: room.slug,
      title: room.title,
      status: expired ? 'CLOSED' : room.status,
      requiresPasscode: room.passcodeHash !== null,
      waitingRoomEnabled: room.waitingRoomEnabled,
      hostDisplayName: room.host.displayName,
      callerRole,
      authMode: callerUser ? 'user' : 'guest_invite',
      createdAt: room.createdAt.toISOString(),
      expiresAt: room.expiresAt ? room.expiresAt.toISOString() : null,
    };
  }

  async joinRoom(
    slug: string,
    callerUser: AuthenticatedUser | undefined,
    dto: JoinRoomDto,
  ): Promise<RoomJoinResponse> {
    let inviteRoomId: string | undefined;
    if (!callerUser) {
      if (!dto.inviteToken) {
        throw new UnauthorizedException('Authentication or valid invite token required');
      }
      const verified = this.inviteTokenService.verifyInvite(dto.inviteToken, slug);
      inviteRoomId = verified.rid;
      if (!dto.guestName) {
        throw new BadRequestException('guestName is required when joining via guest invite');
      }
    }

    const room = await this.prisma.room.findUnique({
      where: { slug },
    });

    if (!room) {
      throw new NotFoundException('Room not found');
    }

    if (inviteRoomId !== undefined && inviteRoomId !== room.id) {
      throw new UnauthorizedException('Invite token does not match this room');
    }

    if (room.status === 'CLOSED') {
      throw new ConflictException('Room is closed');
    }

    if (this.isRoomExpired(room)) {
      throw new ConflictException('Room has expired');
    }

    if (room.passcodeHash !== null) {
      if (!dto.passcode) {
        throw new ForbiddenException('Room passcode is required');
      }
      const passcodeValid = await verifySecret(room.passcodeHash, dto.passcode);
      if (!passcodeValid) {
        throw new ForbiddenException('Invalid room passcode');
      }
    }

    if (callerUser) {
      const role: RoomRole = room.hostId === callerUser.id ? 'HOST' : 'PARTICIPANT';
      const membership = await this.prisma.roomMember.upsert({
        where: {
          roomId_userId: {
            roomId: room.id,
            userId: callerUser.id,
          },
        },
        update: { role },
        create: {
          roomId: room.id,
          userId: callerUser.id,
          role,
        },
      });

      return {
        roomId: room.id,
        slug: room.slug,
        title: room.title,
        role: membership.role,
        participantName: callerUser.displayName,
        guest: false,
        joinedAt: membership.joinedAt.toISOString(),
      };
    }

    return {
      roomId: room.id,
      slug: room.slug,
      title: room.title,
      role: 'PARTICIPANT',
      participantName: dto.guestName ?? 'Guest',
      guest: true,
      joinedAt: new Date().toISOString(),
    };
  }

  async createInvite(
    slug: string,
    hostUser: AuthenticatedUser,
    dto: CreateInviteDto,
  ): Promise<RoomInviteResponse> {
    const room = await this.prisma.room.findUnique({
      where: { slug },
      select: { id: true, slug: true, hostId: true, status: true, expiresAt: true },
    });

    if (!room) {
      throw new NotFoundException('Room not found');
    }

    if (room.hostId !== hostUser.id) {
      throw new ForbiddenException('Only the room host can create guest invite links');
    }

    if (room.status === 'CLOSED') {
      throw new ConflictException('Cannot create invites for a closed room');
    }

    if (this.isRoomExpired(room)) {
      throw new ConflictException('Cannot create invites for an expired room');
    }

    const expiresInSeconds = dto.expiresInSeconds ?? 3600;
    const { inviteToken, expiresAt, jti } = this.inviteTokenService.signInvite({
      roomId: room.id,
      slug: room.slug,
      expiresInSeconds,
    });

    await this.prisma.roomInvite.create({
      data: {
        jti,
        roomId: room.id,
        maxUses: dto.maxUses ?? null,
        expiresAt,
      },
    });

    return {
      inviteToken,
      invitePath: `/rooms/${room.slug}?invite=${encodeURIComponent(inviteToken)}`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async closeRoom(slug: string, hostUser: AuthenticatedUser): Promise<RoomSummary> {
    const room = await this.prisma.room.findUnique({
      where: { slug },
      include: { host: { select: { displayName: true } } },
    });

    if (!room) {
      throw new NotFoundException('Room not found');
    }

    if (room.isSeeded) {
      throw new ForbiddenException(
        'This is a protected demo room and cannot be closed, deleted, or modified.',
      );
    }

    if (room.hostId !== hostUser.id) {
      throw new ForbiddenException('Only the room host can close this room');
    }

    const wasClosed = room.status === 'CLOSED';
    const updated = wasClosed
      ? room
      : await this.prisma.room.update({
          where: { id: room.id },
          data: { status: 'CLOSED', closedAt: new Date() },
          include: { host: { select: { displayName: true } } },
        });

    const closedAtIso = updated.closedAt
      ? updated.closedAt.toISOString()
      : new Date().toISOString();
    if (!wasClosed && updated.closedAt) {
      await this.recordMeetingHistory(updated.id, updated.createdAt, updated.closedAt);
      await this.prisma.auditLog.create({
        data: {
          roomId: updated.id,
          actorId: hostUser.id,
          action: 'room.closed',
          details: { actorName: hostUser.displayName, closedBy: 'host' },
        },
      });
    }
    await this.signalingGateway?.evictRoomOnClose(updated.slug, closedAtIso);

    return {
      id: updated.id,
      slug: updated.slug,
      title: updated.title,
      status: updated.status,
      requiresPasscode: updated.passcodeHash !== null,
      waitingRoomEnabled: updated.waitingRoomEnabled,
      role: 'HOST',
      hostId: updated.hostId,
      hostDisplayName: updated.host.displayName,
      isSeeded: updated.isSeeded,
      createdAt: updated.createdAt.toISOString(),
      closedAt: updated.closedAt ? updated.closedAt.toISOString() : null,
      expiresAt: updated.expiresAt ? updated.expiresAt.toISOString() : null,
    };
  }

  async listMeetingHistory(hostUserId: string): Promise<MeetingHistoryEntry[]> {
    const rooms = await this.prisma.room.findMany({
      where: { hostId: hostUserId, status: 'CLOSED' },
      include: { meetingHistory: true },
      orderBy: { closedAt: 'desc' },
    });

    const entries: MeetingHistoryEntry[] = [];
    for (const room of rooms) {
      const history = room.meetingHistory;
      if (!history) {
        continue;
      }
      entries.push({
        id: history.id,
        roomId: room.id,
        slug: room.slug,
        title: room.title,
        startedAt: history.startedAt.toISOString(),
        endedAt: history.endedAt.toISOString(),
        durationSeconds: history.durationSeconds,
      });
    }
    return entries;
  }

  async getAuditLogs(slug: string, hostUser: AuthenticatedUser): Promise<AuditLogEntry[]> {
    const room = await this.prisma.room.findUnique({
      where: { slug },
      select: { id: true, hostId: true },
    });

    if (!room) {
      throw new NotFoundException('Room not found');
    }
    if (room.hostId !== hostUser.id) {
      throw new ForbiddenException('Only the room host can view audit logs');
    }

    const logs = await this.prisma.auditLog.findMany({
      where: { roomId: room.id },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });

    return logs.map((log) => {
      const details =
        log.details !== null && typeof log.details === 'object' && !Array.isArray(log.details)
          ? (log.details as Record<string, unknown>)
          : null;
      return {
        id: log.id,
        roomId: log.roomId,
        action: log.action,
        actorId: log.actorId,
        actorName: typeof details?.actorName === 'string' ? details.actorName : null,
        details,
        createdAt: log.createdAt.toISOString(),
      };
    });
  }

  private async recordMeetingHistory(
    roomId: string,
    startedAt: Date,
    endedAt: Date,
  ): Promise<void> {
    await this.prisma.meetingHistory.upsert({
      where: { roomId },
      update: {},
      create: {
        roomId,
        startedAt,
        endedAt,
        durationSeconds: Math.max(0, Math.round((endedAt.getTime() - startedAt.getTime()) / 1000)),
      },
    });
  }

  private assertWithinRateLimit(userId: string): void {
    const limit = this.configService.get('ROOM_CREATE_RATE_LIMIT_PER_MINUTE', { infer: true });
    const decision = this.rateLimitService.consume(`room-create:${userId}`, limit, 60000);
    if (!decision.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: `You are creating rooms too quickly. Try again in ${String(decision.retryAfterSeconds)}s.`,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private isRoomExpired(room: { status: RoomStatus; expiresAt: Date | null }): boolean {
    return (
      room.status === 'OPEN' && room.expiresAt !== null && room.expiresAt.getTime() <= Date.now()
    );
  }

  private generateSlug(): string {
    return randomBytes(6).toString('base64url').toLowerCase();
  }
}
