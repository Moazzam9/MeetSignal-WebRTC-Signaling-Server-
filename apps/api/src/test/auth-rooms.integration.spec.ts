import { type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type {
  ApiErrorResponse,
  AuthTokenResponse,
  RoomInviteResponse,
  RoomJoinInfo,
  RoomJoinResponse,
  RoomSummary,
  UserSummary,
} from '@meetsignal/shared';
import { AppModule } from '../app.module';
import { configureApp } from '../app.setup';
import { PrismaService } from '../prisma/prisma.service';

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
  createdAt: Date;
  closedAt: Date | null;
}

interface StoredMember {
  id: string;
  roomId: string;
  userId: string;
  role: 'HOST' | 'PARTICIPANT';
  joinedAt: Date;
}

function createInMemoryPrisma(): PrismaService {
  const users: StoredUser[] = [];
  const refreshTokens: StoredRefreshToken[] = [];
  const rooms: StoredRoom[] = [];
  const members: StoredMember[] = [];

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
          members: { create: { userId: string; role: 'HOST' | 'PARTICIPANT' } };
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
          createdAt: now,
          closedAt: null,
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
        data: { status: 'OPEN' | 'CLOSED'; closedAt: Date };
      }) => {
        const room = rooms.find((r) => r.id === where.id);
        if (!room) return Promise.resolve(null);
        room.status = data.status;
        room.closedAt = data.closedAt;
        const host = users.find((u) => u.id === room.hostId);
        return Promise.resolve({
          ...room,
          host: { displayName: host?.displayName ?? 'Host' },
        });
      },
    },
    roomMember: {
      upsert: ({
        where,
        create,
        update,
      }: {
        where: { roomId_userId: { roomId: string; userId: string } };
        create: { roomId: string; userId: string; role: 'HOST' | 'PARTICIPANT' };
        update: { role: 'HOST' | 'PARTICIPANT' };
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
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };

  return prisma as unknown as PrismaService;
}

describe('Auth & Rooms Integration (HTTP)', () => {
  let app: INestApplication | undefined;
  let httpServer: Parameters<typeof request>[0];

  const envBackup = { ...process.env };

  beforeEach(async () => {
    process.env['NODE_ENV'] = 'test';
    process.env['LOG_LEVEL'] = 'fatal';
    process.env['CORS_ORIGIN'] = 'http://localhost:5173';
    process.env['DATABASE_URL'] = 'postgresql://user:pass@localhost:5432/meetsignal';
    process.env['JWT_ACCESS_SECRET'] = 'integration-test-jwt-secret-min-32-chars!!';
    process.env['JWT_ACCESS_TTL_SECONDS'] = '900';
    process.env['REFRESH_TOKEN_TTL_DAYS'] = '7';
    process.env['INVITE_SIGNING_SECRET'] = 'integration-test-invite-secret-32-chars!!';
    process.env['COOKIE_SECURE'] = 'false';
    process.env['THROTTLE_TTL_MS'] = '60000';
    process.env['THROTTLE_LIMIT'] = '100';

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(createInMemoryPrisma())
      .compile();

    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    httpServer = app.getHttpServer() as Parameters<typeof request>[0];
  });

  afterEach(async () => {
    await app?.close();
    process.env = { ...envBackup };
  });

  function extractRefreshCookie(setCookieHeader: string[] | string | undefined): string {
    const list = Array.isArray(setCookieHeader)
      ? setCookieHeader
      : setCookieHeader
        ? [setCookieHeader]
        : [];
    const match = list.find((c) => c.startsWith('ms_refresh_token='));
    if (!match) throw new Error('Missing ms_refresh_token Set-Cookie header');
    expect(match).toContain('HttpOnly');
    return match.split(';')[0] ?? '';
  }

  it('sets Helmet headers and enforces CORS allowlist', async () => {
    const allowedRes = await request(httpServer)
      .get('/health')
      .set('Origin', 'http://localhost:5173')
      .expect(200);
    expect(allowedRes.headers['x-content-type-options']).toBe('nosniff');
    expect(allowedRes.headers['access-control-allow-origin']).toBe('http://localhost:5173');

    const blockedRes = await request(httpServer)
      .get('/health')
      .set('Origin', 'https://evil.example')
      .expect(200);
    expect(blockedRes.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rejects missing, tampered, and expired JWTs on all protected endpoints', async () => {
    const jwt = new JwtService();
    const expiredToken = await jwt.signAsync(
      { sub: 'user-1', email: 'a@example.com', displayName: 'A' },
      { secret: process.env['JWT_ACCESS_SECRET'] ?? '', expiresIn: -10 },
    );
    const tamperedToken = `${expiredToken.slice(0, -4)}XXXX`;

    const protectedCalls = [
      request(httpServer).get('/auth/me'),
      request(httpServer).post('/auth/logout-all'),
      request(httpServer).post('/rooms').send({ title: 'Test' }),
      request(httpServer).get('/rooms'),
      request(httpServer).get('/rooms/some-slug'),
      request(httpServer).post('/rooms/some-slug/join').send({}),
      request(httpServer).post('/rooms/some-slug/invites').send({}),
      request(httpServer).post('/rooms/some-slug/close'),
    ];

    for (const reqCall of protectedCalls) {
      await reqCall.expect(401);
    }

    await request(httpServer)
      .get('/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`)
      .expect(401);
    await request(httpServer)
      .get('/auth/me')
      .set('Authorization', `Bearer ${tamperedToken}`)
      .expect(401);
  });

  it('returns consistent validation errors for invalid DTO payloads', async () => {
    const badRegister = await request(httpServer)
      .post('/auth/register')
      .send({ email: 'not-an-email', displayName: 'A', password: '123', extraField: true })
      .expect(400);

    const errBody = badRegister.body as ApiErrorResponse;
    expect(errBody.statusCode).toBe(400);
    expect(errBody.path).toBe('/auth/register');
    expect(errBody.message).toBeTruthy();
  });

  it('supports register, login, httpOnly refresh rotation, reuse revocation, and logout', async () => {
    const regRes = await request(httpServer)
      .post('/auth/register')
      .send({ email: 'Alice@Example.com', displayName: 'Alice', password: 'Password123!' })
      .expect(201);

    const regBody = regRes.body as AuthTokenResponse;
    expect(regBody.user.email).toBe('alice@example.com');
    const cookie1 = extractRefreshCookie(regRes.headers['set-cookie']);

    const meRes = await request(httpServer)
      .get('/auth/me')
      .set('Authorization', `Bearer ${regBody.accessToken}`)
      .expect(200);
    expect((meRes.body as UserSummary).email).toBe('alice@example.com');

    // Refresh rotates cookie1 -> cookie2
    const refRes = await request(httpServer)
      .post('/auth/refresh')
      .set('Cookie', [cookie1])
      .expect(200);
    const cookie2 = extractRefreshCookie(refRes.headers['set-cookie']);
    expect(cookie2).not.toBe(cookie1);

    // Replaying rotated cookie1 fails AND revokes family (so cookie2 also fails!)
    await request(httpServer).post('/auth/refresh').set('Cookie', [cookie1]).expect(401);
    await request(httpServer).post('/auth/refresh').set('Cookie', [cookie2]).expect(401);

    // Login again and verify logout revokes the new refresh cookie
    const loginRes = await request(httpServer)
      .post('/auth/login')
      .send({ email: 'alice@example.com', password: 'Password123!' })
      .expect(200);
    const cookie3 = extractRefreshCookie(loginRes.headers['set-cookie']);

    await request(httpServer).post('/auth/logout').set('Cookie', [cookie3]).expect(204);
    await request(httpServer).post('/auth/refresh').set('Cookie', [cookie3]).expect(401);
  });

  it('enforces room authorization, passcode, and signed guest invite links', async () => {
    const hostReg = await request(httpServer)
      .post('/auth/register')
      .send({ email: 'host@example.com', displayName: 'Host', password: 'Password123!' })
      .expect(201);
    const hostToken = (hostReg.body as AuthTokenResponse).accessToken;

    const bobReg = await request(httpServer)
      .post('/auth/register')
      .send({ email: 'bob@example.com', displayName: 'Bob', password: 'Password123!' })
      .expect(201);
    const bobToken = (bobReg.body as AuthTokenResponse).accessToken;

    // Host creates passcode-protected room
    const createRoomRes = await request(httpServer)
      .post('/rooms')
      .set('Authorization', `Bearer ${hostToken}`)
      .send({ title: 'Design Review', passcode: 'pass-4321' })
      .expect(201);
    const room = createRoomRes.body as RoomSummary;
    expect(room.requiresPasscode).toBe(true);
    expect(room.role).toBe('HOST');

    // Bob cannot see Host's room in his list until he joins
    const bobRoomsBefore = await request(httpServer)
      .get('/rooms')
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(bobRoomsBefore.body as RoomSummary[]).toHaveLength(0);

    // Bob cannot create invite or close Host's room
    await request(httpServer)
      .post(`/rooms/${room.slug}/invites`)
      .set('Authorization', `Bearer ${bobToken}`)
      .send({})
      .expect(403);
    await request(httpServer)
      .post(`/rooms/${room.slug}/close`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(403);

    // Host generates signed guest invite
    const inviteRes = await request(httpServer)
      .post(`/rooms/${room.slug}/invites`)
      .set('Authorization', `Bearer ${hostToken}`)
      .send({ expiresInSeconds: 1800 })
      .expect(201);
    const invite = inviteRes.body as RoomInviteResponse;

    // Tampered invite rejected
    await request(httpServer)
      .get(`/rooms/${room.slug}?invite=${encodeURIComponent(`${invite.inviteToken}tamper`)}`)
      .expect(401);

    // Valid invite allows guest to view join info
    const infoRes = await request(httpServer)
      .get(`/rooms/${room.slug}?invite=${encodeURIComponent(invite.inviteToken)}`)
      .expect(200);
    const info = infoRes.body as RoomJoinInfo;
    expect(info.authMode).toBe('guest_invite');
    expect(info.requiresPasscode).toBe(true);

    // Guest join with wrong passcode -> 403; correct passcode -> 200
    await request(httpServer)
      .post(`/rooms/${room.slug}/join`)
      .send({ inviteToken: invite.inviteToken, guestName: 'Guest Sam', passcode: 'wrong' })
      .expect(403);

    const guestJoinRes = await request(httpServer)
      .post(`/rooms/${room.slug}/join`)
      .send({ inviteToken: invite.inviteToken, guestName: 'Guest Sam', passcode: 'pass-4321' })
      .expect(200);
    const guestJoin = guestJoinRes.body as RoomJoinResponse;
    expect(guestJoin.guest).toBe(true);
    expect(guestJoin.role).toBe('PARTICIPANT');

    // Host closes room -> subsequent joins rejected (409)
    await request(httpServer)
      .post(`/rooms/${room.slug}/close`)
      .set('Authorization', `Bearer ${hostToken}`)
      .expect(200);

    await request(httpServer)
      .post(`/rooms/${room.slug}/join`)
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ passcode: 'pass-4321' })
      .expect(409);
  });
});
