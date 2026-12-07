import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/env';
import type { AuthenticatedUser } from '../auth/auth.constants';
import { InviteTokenService } from '../auth/invite-token.service';
import type { PrismaService } from '../prisma/prisma.service';
import { CreateInviteDto } from './dto/create-invite.dto';
import { CreateRoomDto } from './dto/create-room.dto';
import { JoinRoomDto } from './dto/join-room.dto';
import { RoomsService } from './rooms.service';

function makeDto<T extends object>(Cls: new () => T, values: Partial<T>): T {
  return Object.assign(new Cls(), values);
}

interface MockRoom {
  id: string;
  slug: string;
  title: string;
  hostId: string;
  status: 'OPEN' | 'CLOSED';
  passcodeHash: string | null;
  waitingRoomEnabled: boolean;
  createdAt: Date;
  closedAt: Date | null;
  expiresAt: Date | null;
  host: { displayName: string };
}

interface MockMember {
  roomId: string;
  userId: string;
  role: 'HOST' | 'MODERATOR' | 'PARTICIPANT';
  joinedAt: Date;
}

describe('RoomsService', () => {
  let service: RoomsService;
  let inviteService: InviteTokenService;
  let rooms: MockRoom[];
  let members: MockMember[];

  const host: AuthenticatedUser = { id: 'host-1', email: 'host@example.com', displayName: 'Host' };
  const other: AuthenticatedUser = {
    id: 'user-2',
    email: 'other@example.com',
    displayName: 'Other',
  };

  beforeEach(() => {
    rooms = [];
    members = [];

    const mockPrisma = {
      room: {
        create: jest.fn(
          ({
            data,
          }: {
            data: {
              slug: string;
              title: string;
              hostId: string;
              passcodeHash: string | null;
              waitingRoomEnabled?: boolean;
              expiresAt?: Date | null;
              members: { create: { userId: string; role: 'HOST' | 'MODERATOR' | 'PARTICIPANT' } };
            };
          }) => {
            const created: MockRoom = {
              id: `room-${String(rooms.length + 1)}`,
              slug: data.slug,
              title: data.title,
              hostId: data.hostId,
              status: 'OPEN',
              passcodeHash: data.passcodeHash,
              waitingRoomEnabled: data.waitingRoomEnabled === true,
              createdAt: new Date(),
              closedAt: null,
              expiresAt: data.expiresAt ?? null,
              host: { displayName: host.displayName },
            };
            rooms.push(created);
            members.push({
              roomId: created.id,
              userId: data.members.create.userId,
              role: data.members.create.role,
              joinedAt: new Date(),
            });
            return Promise.resolve(created);
          },
        ),
        findMany: jest.fn(() => {
          return Promise.resolve(
            rooms.map((r) => ({
              ...r,
              members: members.filter((m) => m.roomId === r.id),
            })),
          );
        }),
        findUnique: jest.fn(({ where }: { where: { slug: string } }) => {
          return Promise.resolve(rooms.find((r) => r.slug === where.slug) ?? null);
        }),
        update: jest.fn(
          ({
            where,
            data,
          }: {
            where: { id: string };
            data: Partial<MockRoom>;
          }) => {
            const room = rooms.find((r) => r.id === where.id);
            if (!room) return Promise.resolve(null);
            Object.assign(room, data);
            return Promise.resolve(room);
          },
        ),
      },
      roomMember: {
        upsert: jest.fn(
          ({
            where,
            create,
            update,
          }: {
            where: { roomId_userId: { roomId: string; userId: string } };
            create: { roomId: string; userId: string; role: 'HOST' | 'MODERATOR' | 'PARTICIPANT' };
            update: { role: 'HOST' | 'MODERATOR' | 'PARTICIPANT' };
          }) => {
            const existing = members.find(
              (m) =>
                m.roomId === where.roomId_userId.roomId && m.userId === where.roomId_userId.userId,
            );
            if (existing) {
              existing.role = update.role;
              return Promise.resolve(existing);
            }
            const created: MockMember = {
              roomId: create.roomId,
              userId: create.userId,
              role: create.role,
              joinedAt: new Date(),
            };
            members.push(created);
            return Promise.resolve(created);
          },
        ),
      },
      roomInvite: {
        create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 'invite-1', uses: 0, ...data }),
        ),
      },
    } as unknown as PrismaService;

    const configService = {
      get: (key: keyof EnvConfig) => {
        if (key === 'INVITE_SIGNING_SECRET') {
          return 'unit-test-invite-signing-secret-32-chars!!';
        }
        return undefined;
      },
    } as unknown as ConfigService<EnvConfig, true>;

    inviteService = new InviteTokenService(configService);
    service = new RoomsService(mockPrisma, inviteService);
  });

  it('enforces passcode verification and host-only close/invite rules', async () => {
    const room = await service.createRoom(
      host,
      makeDto(CreateRoomDto, { title: 'Weekly Sync', passcode: 'secret12' }),
    );
    expect(room.requiresPasscode).toBe(true);
    expect(room.role).toBe('HOST');
    expect(room.waitingRoomEnabled).toBe(false);

    const waitingRoom = await service.createRoom(
      host,
      makeDto(CreateRoomDto, { title: 'Gated Sync', waitingRoomEnabled: true }),
    );
    expect(waitingRoom.waitingRoomEnabled).toBe(true);

    await expect(service.getJoinInfo(room.slug, undefined, undefined)).rejects.toThrow(
      UnauthorizedException,
    );

    await expect(service.joinRoom(room.slug, other, makeDto(JoinRoomDto, {}))).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      service.joinRoom(room.slug, other, makeDto(JoinRoomDto, { passcode: 'wrong' })),
    ).rejects.toThrow(ForbiddenException);

    const joined = await service.joinRoom(
      room.slug,
      other,
      makeDto(JoinRoomDto, { passcode: 'secret12' }),
    );
    expect(joined.role).toBe('PARTICIPANT');
    expect(joined.guest).toBe(false);

    // Other user cannot create invites or close host's room
    await expect(
      service.createInvite(room.slug, other, makeDto(CreateInviteDto, {})),
    ).rejects.toThrow(ForbiddenException);
    await expect(service.closeRoom(room.slug, other)).rejects.toThrow(ForbiddenException);

    // Host creates signed guest invite
    const invite = await service.createInvite(
      room.slug,
      host,
      makeDto(CreateInviteDto, { expiresInSeconds: 600 }),
    );
    await expect(
      service.joinRoom(
        room.slug,
        undefined,
        makeDto(JoinRoomDto, {
          inviteToken: invite.inviteToken,
          passcode: 'secret12',
        }),
      ),
    ).rejects.toThrow(BadRequestException);

    const guestJoin = await service.joinRoom(
      room.slug,
      undefined,
      makeDto(JoinRoomDto, {
        inviteToken: invite.inviteToken,
        passcode: 'secret12',
        guestName: 'Guest Pat',
      }),
    );
    expect(guestJoin.guest).toBe(true);
    expect(guestJoin.role).toBe('PARTICIPANT');

    // Host closes room -> joining & new invites fail
    const closed = await service.closeRoom(room.slug, host);
    expect(closed.status).toBe('CLOSED');

    await expect(
      service.joinRoom(room.slug, other, makeDto(JoinRoomDto, { passcode: 'secret12' })),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.createInvite(room.slug, host, makeDto(CreateInviteDto, {})),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects closing a room from a promoted moderator (only the host may close)', async () => {
    const room = await service.createRoom(host, makeDto(CreateRoomDto, { title: 'Mod Close' }));
    members.push({
      roomId: room.id,
      userId: other.id,
      role: 'MODERATOR',
      joinedAt: new Date(),
    });

    await expect(service.closeRoom(room.slug, other)).rejects.toThrow(ForbiddenException);
    const info = await service.getJoinInfo(room.slug, host, undefined);
    expect(info.status).toBe('OPEN');

    const closed = await service.closeRoom(room.slug, host);
    expect(closed.status).toBe('CLOSED');
  });
});
