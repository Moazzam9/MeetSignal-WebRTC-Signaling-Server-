import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../prisma/prisma.service';

interface StoredUser {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  isDemo: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface StoredRefreshToken {
  id: string;
  userId: string;
  tokenFamilyId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedByTokenId: string | null;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: Date;
}

interface StoredRoom {
  id: string;
  slug: string;
  title: string;
  hostId: string;
  status: 'OPEN' | 'CLOSED';
  passcodeHash: string | null;
  waitingRoomEnabled: boolean;
  locked: boolean;
  chatPermission: 'EVERYONE' | 'STAFF';
  screenSharePermission: 'EVERYONE' | 'STAFF';
  isSeeded: boolean;
  createdAt: Date;
  closedAt: Date | null;
  expiresAt: Date | null;
}

interface StoredRoomBlock {
  id: string;
  roomId: string;
  userId: string | null;
  inviteJti: string | null;
  createdAt: Date;
}

interface StoredRoomInvite {
  id: string;
  jti: string;
  roomId: string;
  maxUses: number | null;
  uses: number;
  expiresAt: Date;
  createdAt: Date;
}

interface StoredMember {
  id: string;
  roomId: string;
  userId: string;
  role: 'HOST' | 'MODERATOR' | 'PARTICIPANT';
  joinedAt: Date;
}

interface StoredMeetingHistory {
  id: string;
  roomId: string;
  startedAt: Date;
  endedAt: Date;
  durationSeconds: number;
  createdAt: Date;
}

interface StoredAuditLog {
  id: string;
  roomId: string;
  actorId: string | null;
  action: string;
  details: Record<string, unknown> | null;
  createdAt: Date;
}

export function createInMemoryPrisma(): PrismaService {
  const users: StoredUser[] = [];
  const refreshTokens: StoredRefreshToken[] = [];
  const rooms: StoredRoom[] = [];
  const members: StoredMember[] = [];
  const roomBlocks: StoredRoomBlock[] = [];
  const roomInvites: StoredRoomInvite[] = [];
  const meetingHistories: StoredMeetingHistory[] = [];
  const auditLogs: StoredAuditLog[] = [];
  const metadata: { key: string; value: string }[] = [];

  const prisma = {
    ping: () => Promise.resolve({ status: 'up' as const, latencyMs: 1 }),
    user: {
      findUnique: ({ where }: { where: { id?: string; email?: string } }) => {
        const found = users.find(
          (u) => (where.id && u.id === where.id) || (where.email && u.email === where.email),
        );
        return Promise.resolve(found ?? null);
      },
      create: ({
        data,
      }: {
        data: { email: string; displayName: string; passwordHash: string; isDemo?: boolean };
      }) => {
        const now = new Date();
        const created: StoredUser = {
          id: randomUUID(),
          email: data.email,
          displayName: data.displayName,
          passwordHash: data.passwordHash,
          isDemo: data.isDemo === true,
          createdAt: now,
          updatedAt: now,
        };
        users.push(created);
        return Promise.resolve(created);
      },
      upsert: ({
        where,
        update,
        create,
      }: {
        where: { email: string };
        update: Partial<Pick<StoredUser, 'displayName' | 'passwordHash' | 'isDemo'>>;
        create: {
          email: string;
          displayName: string;
          passwordHash: string;
          isDemo?: boolean;
        };
      }) => {
        const existing = users.find((u) => u.email === where.email);
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return Promise.resolve(existing);
        }
        const now = new Date();
        const created: StoredUser = {
          id: randomUUID(),
          email: create.email,
          displayName: create.displayName,
          passwordHash: create.passwordHash,
          isDemo: create.isDemo === true,
          createdAt: now,
          updatedAt: now,
        };
        users.push(created);
        return Promise.resolve(created);
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<Pick<StoredUser, 'email' | 'displayName' | 'passwordHash'>>;
      }) => {
        const user = users.find((u) => u.id === where.id);
        if (!user) return Promise.resolve(null);
        Object.assign(user, data, { updatedAt: new Date() });
        return Promise.resolve(user);
      },
      delete: ({ where }: { where: { id: string } }) => {
        const index = users.findIndex((u) => u.id === where.id);
        if (index === -1) return Promise.resolve(null);
        const [removed] = users.splice(index, 1);
        return Promise.resolve(removed);
      },
      count: ({ where }: { where?: { isDemo?: boolean } } = {}) => {
        const filters = where ?? {};
        const total = users.filter(
          (u) => filters.isDemo === undefined || u.isDemo === filters.isDemo,
        ).length;
        return Promise.resolve(total);
      },
      findMany: ({ where }: { where?: { isDemo?: boolean } } = {}) => {
        const filters = where ?? {};
        const matching = users.filter(
          (u) => filters.isDemo === undefined || u.isDemo === filters.isDemo,
        );
        return Promise.resolve(matching);
      },
    },
    refreshToken: {
      create: ({
        data,
      }: {
        data: {
          id?: string;
          userId: string;
          tokenFamilyId: string;
          tokenHash: string;
          expiresAt: Date;
          userAgent: string | null;
          ipAddress: string | null;
        };
      }) => {
        const created: StoredRefreshToken = {
          id: data.id ?? randomUUID(),
          userId: data.userId,
          tokenFamilyId: data.tokenFamilyId,
          tokenHash: data.tokenHash,
          expiresAt: data.expiresAt,
          revokedAt: null,
          replacedByTokenId: null,
          userAgent: data.userAgent,
          ipAddress: data.ipAddress,
          createdAt: new Date(),
        };
        refreshTokens.push(created);
        return Promise.resolve(created);
      },
      findUnique: ({ where }: { where: { tokenHash: string } }) => {
        const found = refreshTokens.find((rt) => rt.tokenHash === where.tokenHash);
        if (!found) return Promise.resolve(null);
        const user = users.find((u) => u.id === found.userId);
        return Promise.resolve(user ? { ...found, user } : null);
      },
      update: ({ where, data }: { where: { id: string }; data: Partial<StoredRefreshToken> }) => {
        const target = refreshTokens.find((rt) => rt.id === where.id);
        if (target) Object.assign(target, data);
        return Promise.resolve(target ?? null);
      },
      updateMany: ({
        where,
        data,
      }: {
        where: {
          id?: string;
          userId?: string;
          tokenFamilyId?: string;
          tokenHash?: string;
          revokedAt?: null;
        };
        data: Partial<StoredRefreshToken>;
      }) => {
        let count = 0;
        for (const rt of refreshTokens) {
          if (where.id && rt.id !== where.id) continue;
          if (where.userId && rt.userId !== where.userId) continue;
          if (where.tokenFamilyId && rt.tokenFamilyId !== where.tokenFamilyId) continue;
          if (where.tokenHash && rt.tokenHash !== where.tokenHash) continue;
          if (where.revokedAt === null && rt.revokedAt !== null) continue;
          Object.assign(rt, data);
          count += 1;
        }
        return Promise.resolve({ count });
      },
    },
    room: {
      create: ({
        data,
      }: {
        data: {
          slug: string;
          title: string;
          hostId: string;
          passcodeHash: string | null;
          waitingRoomEnabled?: boolean;
          locked?: boolean;
          chatPermission?: 'EVERYONE' | 'STAFF';
          screenSharePermission?: 'EVERYONE' | 'STAFF';
          isSeeded?: boolean;
          expiresAt?: Date | null;
          members: { create: { userId: string; role: 'HOST' | 'MODERATOR' | 'PARTICIPANT' } };
        };
      }) => {
        const now = new Date();
        const created: StoredRoom = {
          id: randomUUID(),
          slug: data.slug,
          title: data.title,
          hostId: data.hostId,
          status: 'OPEN',
          passcodeHash: data.passcodeHash,
          waitingRoomEnabled: data.waitingRoomEnabled === true,
          locked: data.locked === true,
          chatPermission: data.chatPermission ?? 'EVERYONE',
          screenSharePermission: data.screenSharePermission ?? 'EVERYONE',
          isSeeded: data.isSeeded === true,
          createdAt: now,
          closedAt: null,
          expiresAt: data.expiresAt ?? null,
        };
        rooms.push(created);
        members.push({
          id: randomUUID(),
          roomId: created.id,
          userId: data.members.create.userId,
          role: data.members.create.role,
          joinedAt: now,
        });
        const host = users.find((u) => u.id === created.hostId);
        return Promise.resolve({
          ...created,
          host: { displayName: host?.displayName ?? 'Host' },
        });
      },
      findMany: ({
        where,
        include,
      }: {
        where?: {
          OR?: Array<{ hostId?: string }>;
          hostId?: string;
          status?: 'OPEN' | 'CLOSED';
        };
        include?: { meetingHistory?: boolean };
      } = {}) => {
        let matching: StoredRoom[];
        let memberUserId: string | null = null;
        if (where?.OR) {
          memberUserId = where.OR[0]?.hostId ?? '';
          matching = rooms.filter(
            (r) =>
              r.hostId === memberUserId ||
              members.some((m) => m.roomId === r.id && m.userId === memberUserId),
          );
        } else {
          matching = rooms.filter((r) => {
            if (where?.hostId !== undefined && r.hostId !== where.hostId) return false;
            if (where?.status !== undefined && r.status !== where.status) return false;
            return true;
          });
        }
        matching = matching.slice().sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return Promise.resolve(
          matching.map((r) => {
            const host = users.find((u) => u.id === r.hostId);
            const base = {
              ...r,
              host: { displayName: host?.displayName ?? 'Host' },
              members:
                memberUserId === null
                  ? []
                  : members.filter((m) => m.roomId === r.id && m.userId === memberUserId),
            };
            if (include?.meetingHistory) {
              return {
                ...base,
                meetingHistory: meetingHistories.find((h) => h.roomId === r.id) ?? null,
              };
            }
            return base;
          }),
        );
      },
      findUnique: ({ where }: { where: { slug: string } }) => {
        const room = rooms.find((r) => r.slug === where.slug);
        if (!room) return Promise.resolve(null);
        const host = users.find((u) => u.id === room.hostId);
        return Promise.resolve({
          ...room,
          host: { displayName: host?.displayName ?? 'Host' },
        });
      },
      count: ({
        where,
      }: {
        where?: { hostId?: string; status?: 'OPEN' | 'CLOSED'; isSeeded?: boolean };
      } = {}) => {
        const filters = where ?? {};
        const total = rooms.filter((r) => {
          if (filters.hostId !== undefined && r.hostId !== filters.hostId) return false;
          if (filters.status !== undefined && r.status !== filters.status) return false;
          if (filters.isSeeded !== undefined && r.isSeeded !== filters.isSeeded) return false;
          return true;
        }).length;
        return Promise.resolve(total);
      },
      update: ({ where, data }: { where: { id: string }; data: Partial<StoredRoom> }) => {
        const room = rooms.find((r) => r.id === where.id);
        if (!room) return Promise.resolve(null);
        Object.assign(room, data);
        const host = users.find((u) => u.id === room.hostId);
        return Promise.resolve({
          ...room,
          host: { displayName: host?.displayName ?? 'Host' },
        });
      },
      upsert: ({
        where,
        update,
        create,
      }: {
        where: { slug: string };
        update: Partial<StoredRoom>;
        create: {
          slug: string;
          title: string;
          hostId: string;
          waitingRoomEnabled?: boolean;
          passcodeHash: string | null;
          isSeeded?: boolean;
        };
      }) => {
        const existing = rooms.find((r) => r.slug === where.slug);
        if (existing) {
          Object.assign(existing, update);
          const host = users.find((u) => u.id === existing.hostId);
          return Promise.resolve({
            ...existing,
            host: { displayName: host?.displayName ?? 'Host' },
          });
        }
        const now = new Date();
        const created: StoredRoom = {
          id: randomUUID(),
          slug: create.slug,
          title: create.title,
          hostId: create.hostId,
          status: 'OPEN',
          passcodeHash: create.passcodeHash,
          waitingRoomEnabled: create.waitingRoomEnabled === true,
          locked: false,
          chatPermission: 'EVERYONE',
          screenSharePermission: 'EVERYONE',
          isSeeded: create.isSeeded === true,
          createdAt: now,
          closedAt: null,
          expiresAt: null,
        };
        rooms.push(created);
        const host = users.find((u) => u.id === created.hostId);
        return Promise.resolve({
          ...created,
          host: { displayName: host?.displayName ?? 'Host' },
        });
      },
    },
    roomMember: {
      findUnique: ({ where }: { where: { roomId_userId: { roomId: string; userId: string } } }) => {
        const found = members.find(
          (m) => m.roomId === where.roomId_userId.roomId && m.userId === where.roomId_userId.userId,
        );
        return Promise.resolve(found ? { role: found.role } : null);
      },
      upsert: ({
        where,
        create,
        update,
      }: {
        where: { roomId_userId: { roomId: string; userId: string } };
        create: { roomId: string; userId: string; role: 'HOST' | 'MODERATOR' | 'PARTICIPANT' };
        update: { role: 'HOST' | 'MODERATOR' | 'PARTICIPANT' };
      }) => {
        const existing = members.find(
          (m) => m.roomId === where.roomId_userId.roomId && m.userId === where.roomId_userId.userId,
        );
        if (existing) {
          existing.role = update.role;
          return Promise.resolve(existing);
        }
        const created: StoredMember = {
          id: randomUUID(),
          roomId: create.roomId,
          userId: create.userId,
          role: create.role,
          joinedAt: new Date(),
        };
        members.push(created);
        return Promise.resolve(created);
      },
    },
    roomBlock: {
      findMany: ({
        where,
      }: {
        where: { roomId: string };
        select?: { userId?: boolean; inviteJti?: boolean };
      }) => {
        const found = roomBlocks
          .filter((b) => b.roomId === where.roomId)
          .map((b) => ({ userId: b.userId, inviteJti: b.inviteJti }));
        return Promise.resolve(found);
      },
      upsert: ({
        where,
        create,
      }: {
        where: {
          roomId_userId?: { roomId: string; userId: string };
          roomId_inviteJti?: { roomId: string; inviteJti: string };
        };
        update?: Record<string, never>;
        create: { roomId: string; userId?: string; inviteJti?: string };
      }) => {
        const existing = roomBlocks.find((b) => {
          if (where.roomId_userId) {
            return (
              b.roomId === where.roomId_userId.roomId && b.userId === where.roomId_userId.userId
            );
          }
          if (where.roomId_inviteJti) {
            return (
              b.roomId === where.roomId_inviteJti.roomId &&
              b.inviteJti === where.roomId_inviteJti.inviteJti
            );
          }
          return false;
        });
        if (existing) {
          return Promise.resolve(existing);
        }
        const created: StoredRoomBlock = {
          id: randomUUID(),
          roomId: create.roomId,
          userId: create.userId ?? null,
          inviteJti: create.inviteJti ?? null,
          createdAt: new Date(),
        };
        roomBlocks.push(created);
        return Promise.resolve(created);
      },
    },
    roomInvite: {
      create: ({
        data,
      }: {
        data: {
          jti: string;
          roomId: string;
          maxUses: number | null;
          expiresAt: Date;
        };
      }) => {
        const created: StoredRoomInvite = {
          id: randomUUID(),
          jti: data.jti,
          roomId: data.roomId,
          maxUses: data.maxUses,
          uses: 0,
          expiresAt: data.expiresAt,
          createdAt: new Date(),
        };
        roomInvites.push(created);
        return Promise.resolve(created);
      },
      findUnique: ({ where }: { where: { jti: string } }) => {
        const found = roomInvites.find((invite) => invite.jti === where.jti);
        return Promise.resolve(found ?? null);
      },
      update: ({
        where,
        data,
      }: {
        where: { jti: string };
        data: { uses?: { increment: number } };
      }) => {
        const invite = roomInvites.find((entry) => entry.jti === where.jti);
        if (!invite) return Promise.resolve(null);
        if (data.uses?.increment) {
          invite.uses += data.uses.increment;
        }
        return Promise.resolve(invite);
      },
    },
    meetingHistory: {
      upsert: ({
        where,
        create,
      }: {
        where: { roomId: string };
        update?: Record<string, never>;
        create: {
          roomId: string;
          startedAt: Date;
          endedAt: Date;
          durationSeconds: number;
        };
      }) => {
        const existing = meetingHistories.find((h) => h.roomId === where.roomId);
        if (existing) {
          return Promise.resolve(existing);
        }
        const created: StoredMeetingHistory = {
          id: randomUUID(),
          roomId: create.roomId,
          startedAt: create.startedAt,
          endedAt: create.endedAt,
          durationSeconds: create.durationSeconds,
          createdAt: new Date(),
        };
        meetingHistories.push(created);
        return Promise.resolve(created);
      },
    },
    auditLog: {
      create: ({
        data,
      }: {
        data: {
          roomId: string;
          actorId?: string | null;
          action: string;
          details?: Record<string, unknown> | null;
        };
      }) => {
        const created: StoredAuditLog = {
          id: randomUUID(),
          roomId: data.roomId,
          actorId: data.actorId ?? null,
          action: data.action,
          details: data.details ?? null,
          createdAt: new Date(),
        };
        auditLogs.push(created);
        return Promise.resolve(created);
      },
      findMany: ({
        where,
      }: {
        where: { roomId: string };
        orderBy?: { createdAt?: 'asc' | 'desc' };
        take?: number;
      }) => {
        const found = auditLogs
          .filter((l) => l.roomId === where.roomId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return Promise.resolve(found);
      },
    },
    systemMetadata: {
      upsert: ({
        where,
        update,
        create,
      }: {
        where: { key: string };
        update: { value: string };
        create: { key: string; value: string };
      }) => {
        const existing = metadata.find((m) => m.key === where.key);
        if (existing) {
          existing.value = update.value;
          return Promise.resolve(existing);
        }
        const created = { key: create.key, value: create.value, updatedAt: new Date() };
        metadata.push(created);
        return Promise.resolve(created);
      },
    },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };

  return prisma as unknown as PrismaService;
}
