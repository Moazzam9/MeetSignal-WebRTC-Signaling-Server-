import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import type {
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
import { PrismaService } from '../prisma/prisma.service';
import { SignalingGateway } from '../signaling/signaling.gateway';
import type { CreateInviteDto } from './dto/create-invite.dto';
import type { CreateRoomDto } from './dto/create-room.dto';
import type { JoinRoomDto } from './dto/join-room.dto';

@Injectable()
export class RoomsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inviteTokenService: InviteTokenService,
    @Optional() private readonly signalingGateway?: SignalingGateway,
  ) {}

  async createRoom(user: AuthenticatedUser, dto: CreateRoomDto): Promise<RoomSummary> {
    const passcodeHash = dto.passcode ? await hashSecret(dto.passcode) : null;
    const slug = this.generateSlug();
    const expiresAt =
      dto.expiresInSeconds !== undefined ? new Date(Date.now() + dto.expiresInSeconds * 1000) : null;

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

    if (room.hostId !== hostUser.id) {
      throw new ForbiddenException('Only the room host can close this room');
    }

    const updated =
      room.status === 'CLOSED'
        ? room
        : await this.prisma.room.update({
            where: { id: room.id },
            data: { status: 'CLOSED', closedAt: new Date() },
            include: { host: { select: { displayName: true } } },
          });

    const closedAtIso = updated.closedAt
      ? updated.closedAt.toISOString()
      : new Date().toISOString();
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
      createdAt: updated.createdAt.toISOString(),
      closedAt: updated.closedAt ? updated.closedAt.toISOString() : null,
      expiresAt: updated.expiresAt ? updated.expiresAt.toISOString() : null,
    };
  }

  private isRoomExpired(room: { status: RoomStatus; expiresAt: Date | null }): boolean {
    return room.status === 'OPEN' && room.expiresAt !== null && room.expiresAt.getTime() <= Date.now();
  }

  private generateSlug(): string {
    return randomBytes(6).toString('base64url').toLowerCase();
  }
}
