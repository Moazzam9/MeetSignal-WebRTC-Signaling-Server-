import { ConflictException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'node:crypto';
import type { EnvConfig } from '../config/env';
import type { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import { ChangePasswordDto } from './dto/change-password.dto';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';

function makeDto<T extends object>(Cls: new () => T, values: Partial<T>): T {
  return Object.assign(new Cls(), values);
}

interface MockUser {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  isDemo: boolean;
  createdAt: Date;
}

interface MockRefreshToken {
  id: string;
  userId: string;
  tokenFamilyId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedByTokenId: string | null;
  userAgent: string | null;
  ipAddress: string | null;
}

describe('AuthService', () => {
  let service: AuthService;
  let users: MockUser[];
  let refreshTokens: MockRefreshToken[];

  beforeEach(() => {
    users = [];
    refreshTokens = [];

    const mockPrisma = {
      user: {
        findUnique: jest.fn(({ where }: { where: { email?: string; id?: string } }) => {
          const found = users.find(
            (u) => (where.email && u.email === where.email) || (where.id && u.id === where.id),
          );
          return Promise.resolve(found ?? null);
        }),
        create: jest.fn(
          ({
            data,
          }: {
            data: { email: string; displayName: string; passwordHash: string; isDemo?: boolean };
          }) => {
            const created: MockUser = {
              id: `user-${String(users.length + 1)}`,
              email: data.email,
              displayName: data.displayName,
              passwordHash: data.passwordHash,
              isDemo: data.isDemo === true,
              createdAt: new Date(),
            };
            users.push(created);
            return Promise.resolve(created);
          },
        ),
        update: jest.fn(({ where, data }: { where: { id: string }; data: Partial<MockUser> }) => {
          const user = users.find((u) => u.id === where.id);
          if (!user) return Promise.resolve(null);
          Object.assign(user, data);
          return Promise.resolve(user);
        }),
        delete: jest.fn(({ where }: { where: { id: string } }) => {
          const index = users.findIndex((u) => u.id === where.id);
          if (index === -1) return Promise.resolve(null);
          const [removed] = users.splice(index, 1);
          return Promise.resolve(removed);
        }),
      },
      refreshToken: {
        create: jest.fn(
          ({
            data,
          }: {
            data: Omit<MockRefreshToken, 'id' | 'revokedAt' | 'replacedByTokenId'> & {
              id?: string;
            };
          }) => {
            const created: MockRefreshToken = {
              id: data.id ?? `rt-${String(refreshTokens.length + 1)}`,
              userId: data.userId,
              tokenFamilyId: data.tokenFamilyId,
              tokenHash: data.tokenHash,
              expiresAt: data.expiresAt,
              revokedAt: null,
              replacedByTokenId: null,
              userAgent: data.userAgent,
              ipAddress: data.ipAddress,
            };
            refreshTokens.push(created);
            return Promise.resolve(created);
          },
        ),
        findUnique: jest.fn(({ where }: { where: { tokenHash: string } }) => {
          const found = refreshTokens.find((rt) => rt.tokenHash === where.tokenHash);
          if (!found) return Promise.resolve(null);
          const user = users.find((u) => u.id === found.userId);
          return Promise.resolve(user ? { ...found, user } : null);
        }),
        update: jest.fn(
          ({ where, data }: { where: { id: string }; data: Partial<MockRefreshToken> }) => {
            const target = refreshTokens.find((rt) => rt.id === where.id);
            if (target) Object.assign(target, data);
            return Promise.resolve(target ?? null);
          },
        ),
        updateMany: jest.fn(
          ({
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
            data: Partial<MockRefreshToken>;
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
        ),
      },
      $transaction: jest.fn((fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma)),
    } as unknown as PrismaService;

    const configService = {
      get: (key: keyof EnvConfig) => {
        if (key === 'JWT_ACCESS_SECRET') return 'unit-test-jwt-access-secret-32-chars!!';
        if (key === 'JWT_ACCESS_TTL_SECONDS') return 900;
        if (key === 'REFRESH_TOKEN_TTL_DAYS') return 7;
        return undefined;
      },
    } as unknown as ConfigService<EnvConfig, true>;

    service = new AuthService(mockPrisma, new JwtService(), configService);
  });

  it('registers a user with Argon2id hash and rejects duplicate email', async () => {
    const result = await service.register(
      makeDto(RegisterDto, {
        email: 'alice@example.com',
        displayName: 'Alice',
        password: 'Password123!',
      }),
      {},
    );

    expect(result.response.user.email).toBe('alice@example.com');
    expect(result.response.accessToken).toBeTruthy();
    expect(users[0]?.passwordHash).toMatch(/^\$argon2id\$/);

    await expect(
      service.register(
        makeDto(RegisterDto, {
          email: 'alice@example.com',
          displayName: 'Alice 2',
          password: 'Password123!',
        }),
        {},
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('logs in with valid password and rejects invalid credentials', async () => {
    await service.register(
      makeDto(RegisterDto, {
        email: 'bob@example.com',
        displayName: 'Bob',
        password: 'StrongPassword99!',
      }),
      {},
    );

    const loggedIn = await service.login(
      makeDto(LoginDto, { email: 'bob@example.com', password: 'StrongPassword99!' }),
      {},
    );
    expect(loggedIn.response.user.displayName).toBe('Bob');

    await expect(
      service.login(
        makeDto(LoginDto, { email: 'bob@example.com', password: 'wrong-password' }),
        {},
      ),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rotates refresh token and revokes entire family on reuse', async () => {
    const initial = await service.register(
      makeDto(RegisterDto, {
        email: 'carol@example.com',
        displayName: 'Carol',
        password: 'Password123!',
      }),
      {},
    );

    const rotated = await service.refresh(initial.refreshToken, {});
    expect(rotated.refreshToken).not.toBe(initial.refreshToken);

    const oldHash = createHash('sha256').update(initial.refreshToken).digest('hex');
    expect(refreshTokens.find((t) => t.tokenHash === oldHash)?.revokedAt).not.toBeNull();

    // Reusing the already-rotated token triggers family revocation
    await expect(service.refresh(initial.refreshToken, {})).rejects.toThrow(/revoked/);

    // Subsequent refresh using the newer token in the same family must now also fail
    await expect(service.refresh(rotated.refreshToken, {})).rejects.toThrow(/revoked/);
  });

  it('revokes tokens on logout and logoutAll', async () => {
    const s1 = await service.register(
      makeDto(RegisterDto, {
        email: 'dave@example.com',
        displayName: 'Dave',
        password: 'Password123!',
      }),
      {},
    );
    const s2 = await service.login(
      makeDto(LoginDto, { email: 'dave@example.com', password: 'Password123!' }),
      {},
    );

    await service.logout(s1.refreshToken);
    await expect(service.refresh(s1.refreshToken, {})).rejects.toThrow(UnauthorizedException);

    await service.logoutAll(s2.response.user.id);
    await expect(service.refresh(s2.refreshToken, {})).rejects.toThrow(UnauthorizedException);
  });

  describe('demo account immutability', () => {
    async function seedDemoUser(): Promise<MockUser> {
      const registered = await service.register(
        makeDto(RegisterDto, {
          email: 'demo@example.com',
          displayName: 'Demo User',
          password: 'Password123!',
        }),
        {},
      );
      const demo = users.find((u) => u.id === registered.response.user.id);
      if (!demo) throw new Error('Demo user not found in mock store');
      demo.isDemo = true;
      return demo;
    }

    it('forbids demo accounts from changing their password', async () => {
      const demo = await seedDemoUser();
      await expect(
        service.changePassword(
          demo.id,
          makeDto(ChangePasswordDto, {
            currentPassword: 'Password123!',
            newPassword: 'NewPassword123!',
          }),
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('forbids demo accounts from changing their email', async () => {
      const demo = await seedDemoUser();
      await expect(
        service.updateProfile(
          demo.id,
          makeDto(UpdateProfileDto, { email: 'newemail@example.com' }),
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('forbids deleting demo accounts', async () => {
      const demo = await seedDemoUser();
      await expect(service.deleteAccount(demo.id)).rejects.toThrow(ForbiddenException);
    });

    it('allows non-demo users to change their password and delete their account', async () => {
      const registered = await service.register(
        makeDto(RegisterDto, {
          email: 'normal@example.com',
          displayName: 'Normal User',
          password: 'Password123!',
        }),
        {},
      );
      const normal = users.find((u) => u.id === registered.response.user.id);
      if (!normal) throw new Error('Normal user not found in mock store');
      expect(normal.isDemo).toBe(false);

      await expect(
        service.changePassword(
          normal.id,
          makeDto(ChangePasswordDto, {
            currentPassword: 'Password123!',
            newPassword: 'NewPassword123!',
          }),
        ),
      ).resolves.toBeUndefined();

      await expect(service.deleteAccount(normal.id)).resolves.toBeUndefined();
      expect(users.find((u) => u.id === normal.id)).toBeUndefined();
    });
  });
});
