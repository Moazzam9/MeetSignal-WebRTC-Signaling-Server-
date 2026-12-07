import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../prisma/prisma.service';

interface StoredUser {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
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

export function createInMemoryPrisma(): PrismaService {
  const users: StoredUser[] = [];
  const refreshTokens: StoredRefreshToken[] = [];
  const rooms: StoredRoom[] = [];
  const members: StoredMember[] = [];
  const roomBlocks: StoredRoomBlock[] = [];
  const roomInvites: StoredRoomInvite[] = [];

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
        data: { email: string; displayName: string; passwordHash: string };
      }) => {
        const now = new Date();
        const created: StoredUser = {
          id: randomUUID(),
          email: data.email,
          displayName: data.displayName,
          passwordHash: data.passwordHash,
          createdAt: now,
          updatedAt: now,
        };
        users.push(created);
        return Promise.resolve(created);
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
      findMany: ({ where }: { where: { OR: Array<{ hostId?: string }> } }) => {
        const userId = where.OR[0]?.hostId ?? '';
        const matching = rooms
          .filter(
            (r) =>
              r.hostId === userId || members.some((m) => m.roomId === r.id && m.userId === userId),
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map((r) => {
            const host = users.find((u) => u.id === r.hostId);
            return {
              ...r,
              host: { displayName: host?.displayName ?? 'Host' },
              members: members.filter((m) => m.roomId === r.id && m.userId === userId),
            };
          });
        return Promise.resolve(matching);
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
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<StoredRoom>;
      }) => {
        const room = rooms.find((r) => r.id === where.id);
        if (!room) return Promise.resolve(null);
        Object.assign(room, data);
        const host = users.find((u) => u.id === room.hostId);
        return Promise.resolve({
          ...room,
          host: { displayName: host?.displayName ?? 'Host' },
        });
      },
    },
    roomMember: {
      findUnique: ({
        where,
      }: {
        where: { roomId_userId: { roomId: string; userId: string } };
      }) => {
        const found = members.find(
          (m) =>
            m.roomId === where.roomId_userId.roomId && m.userId === where.roomId_userId.userId,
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
        where: { roomId_userId?: { roomId: string; userId: string }; roomId_inviteJti?: { roomId: string; inviteJti: string } };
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
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };

  return prisma as unknown as PrismaService;
}
