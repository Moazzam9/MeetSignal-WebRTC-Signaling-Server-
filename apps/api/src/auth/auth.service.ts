import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type {
  AuthTokenResponse,
  DemoConfigResponse,
  UserSummary,
} from '@meetsignal/shared';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { EnvConfig } from '../config/env';
import { DEMO_ACCOUNTS, type DemoAccountDefinition } from '../config/demo';
import { hashSecret, verifySecret } from '../common/password.util';
import { PrismaService } from '../prisma/prisma.service';
import type { AccessTokenPayload } from './auth.constants';
import type { ChangePasswordDto } from './dto/change-password.dto';
import type { LoginDto } from './dto/login.dto';
import type { RegisterDto } from './dto/register.dto';
import type { UpdateProfileDto } from './dto/update-profile.dto';

const DUMMY_ARGON2ID_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$GJ64+B72s37ICv8x3/ttSQ$/2MnIivAFLgUxogh2Szua8GitbY5buIP46I62MyyM8U';

export interface RequestClientMeta {
  ipAddress?: string;
  userAgent?: string;
}

export interface AuthSessionResult {
  response: AuthTokenResponse;
  refreshToken: string;
  refreshExpiresAt: Date;
}

interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  createdAt: Date;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService<EnvConfig, true>,
  ) {}

  async register(dto: RegisterDto, meta: RequestClientMeta): Promise<AuthSessionResult> {
    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException('Email is already registered');
    }

    const passwordHash = await hashSecret(dto.password);
    const user = await this.prisma.user.create({
      data: {
        email: dto.email,
        displayName: dto.displayName,
        passwordHash,
      },
      select: {
        id: true,
        email: true,
        displayName: true,
        createdAt: true,
      },
    });

    return this.createSessionForUser(user, randomUUID(), meta);
  }

  async login(dto: LoginDto, meta: RequestClientMeta): Promise<AuthSessionResult> {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: {
        id: true,
        email: true,
        displayName: true,
        passwordHash: true,
        createdAt: true,
      },
    });

    if (!user) {
      await verifySecret(DUMMY_ARGON2ID_HASH, dto.password);
      throw new UnauthorizedException('Invalid email or password');
    }

    const passwordValid = await verifySecret(user.passwordHash, dto.password);
    if (!passwordValid) {
      throw new UnauthorizedException('Invalid email or password');
    }

    return this.createSessionForUser(
      {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        createdAt: user.createdAt,
      },
      randomUUID(),
      meta,
    );
  }

  async refresh(
    rawRefreshToken: string | undefined,
    meta: RequestClientMeta,
  ): Promise<AuthSessionResult> {
    if (!rawRefreshToken || rawRefreshToken.trim().length === 0) {
      throw new UnauthorizedException('Refresh token is missing');
    }

    const tokenHash = this.hashRefreshToken(rawRefreshToken);
    const existing = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            displayName: true,
            createdAt: true,
          },
        },
      },
    });

    if (!existing) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (existing.revokedAt !== null) {
      this.logger.warn(
        { userId: existing.userId, tokenFamilyId: existing.tokenFamilyId },
        'Detected refresh token reuse; revoking entire token family',
      );
      await this.prisma.refreshToken.updateMany({
        where: { tokenFamilyId: existing.tokenFamilyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Refresh token has been revoked');
    }

    if (existing.expiresAt <= new Date()) {
      await this.prisma.refreshToken.update({
        where: { id: existing.id },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Refresh token has expired');
    }

    const nextRawToken = this.generateOpaqueRefreshToken();
    const nextTokenHash = this.hashRefreshToken(nextRawToken);
    const nextExpiresAt = this.computeRefreshExpiry();
    const nextTokenId = randomUUID();

    await this.prisma.$transaction(async (tx) => {
      await tx.refreshToken.create({
        data: {
          id: nextTokenId,
          userId: existing.userId,
          tokenFamilyId: existing.tokenFamilyId,
          tokenHash: nextTokenHash,
          expiresAt: nextExpiresAt,
          userAgent: meta.userAgent ?? null,
          ipAddress: meta.ipAddress ?? null,
        },
      });

      const updated = await tx.refreshToken.updateMany({
        where: { id: existing.id, revokedAt: null },
        data: {
          revokedAt: new Date(),
          replacedByTokenId: nextTokenId,
        },
      });

      if (updated.count === 0) {
        throw new UnauthorizedException('Refresh token has already been rotated');
      }
    });

    const response = await this.buildAuthResponse(existing.user);
    return {
      response,
      refreshToken: nextRawToken,
      refreshExpiresAt: nextExpiresAt,
    };
  }

  async logout(rawRefreshToken: string | undefined): Promise<void> {
    if (!rawRefreshToken || rawRefreshToken.trim().length === 0) {
      return;
    }

    const tokenHash = this.hashRefreshToken(rawRefreshToken);
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async logoutAll(userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async getProfile(userId: string): Promise<UserSummary> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        displayName: true,
        createdAt: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException('User account no longer exists');
    }

    return this.toUserSummary(user);
  }

  async changePassword(userId: string, dto: ChangePasswordDto): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true, isDemo: true },
    });

    if (!user) {
      throw new UnauthorizedException('User account no longer exists');
    }

    if (user.isDemo) {
      throw new ForbiddenException('Demo accounts cannot change their password.');
    }

    const currentValid = await verifySecret(user.passwordHash, dto.currentPassword);
    if (!currentValid) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    const passwordHash = await hashSecret(dto.newPassword);
    await this.prisma.user.update({ where: { id: userId }, data: { passwordHash } });
  }

  async updateProfile(userId: string, dto: UpdateProfileDto): Promise<UserSummary> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, isDemo: true },
    });

    if (!user) {
      throw new UnauthorizedException('User account no longer exists');
    }

    const emailChanging = dto.email !== undefined && dto.email !== user.email;
    if (emailChanging && user.isDemo) {
      throw new ForbiddenException('Demo accounts cannot change their email address.');
    }

    if (emailChanging && dto.email) {
      const existing = await this.prisma.user.findUnique({
        where: { email: dto.email },
        select: { id: true },
      });
      if (existing && existing.id !== userId) {
        throw new ConflictException('Email is already registered');
      }
    }

    const data: { email?: string; displayName?: string } = {};
    if (emailChanging && dto.email) {
      data.email = dto.email;
    }
    if (dto.displayName !== undefined) {
      data.displayName = dto.displayName;
    }

    if (Object.keys(data).length > 0) {
      await this.prisma.user.update({ where: { id: userId }, data });
    }

    return this.getProfile(userId);
  }

  async deleteAccount(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, isDemo: true },
    });

    if (!user) {
      throw new UnauthorizedException('User account no longer exists');
    }

    if (user.isDemo) {
      throw new ForbiddenException('Demo accounts cannot be deleted.');
    }

    await this.prisma.user.delete({ where: { id: userId } });
  }

  getDemoConfig(): DemoConfigResponse {
    const demoMode = this.configService.get('DEMO_MODE', { infer: true });
    if (!demoMode) {
      return { demoMode: false, accounts: [] };
    }

    return {
      demoMode: true,
      accounts: DEMO_ACCOUNTS.map((account) => ({
        role: account.role,
        label: account.label,
        email: account.email,
        displayName: account.displayName,
        password: this.resolveDemoPassword(account),
      })),
    };
  }

  private resolveDemoPassword(account: DemoAccountDefinition): string {
    const fromEnv = this.configService.get(account.passwordEnvKey, { infer: true });
    return fromEnv ?? account.defaultPassword;
  }

  private async createSessionForUser(
    user: UserRecord,
    tokenFamilyId: string,
    meta: RequestClientMeta,
  ): Promise<AuthSessionResult> {
    const refreshToken = this.generateOpaqueRefreshToken();
    const tokenHash = this.hashRefreshToken(refreshToken);
    const refreshExpiresAt = this.computeRefreshExpiry();

    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenFamilyId,
        tokenHash,
        expiresAt: refreshExpiresAt,
        userAgent: meta.userAgent ?? null,
        ipAddress: meta.ipAddress ?? null,
      },
    });

    const response = await this.buildAuthResponse(user);
    return {
      response,
      refreshToken,
      refreshExpiresAt,
    };
  }

  private async buildAuthResponse(user: UserRecord): Promise<AuthTokenResponse> {
    const ttlSeconds = this.configService.get('JWT_ACCESS_TTL_SECONDS', { infer: true });
    const secret = this.configService.get('JWT_ACCESS_SECRET', { infer: true });
    const payload: AccessTokenPayload = {
      sub: user.id,
      email: user.email,
      displayName: user.displayName,
    };

    const accessToken = await this.jwtService.signAsync(payload, {
      secret,
      expiresIn: ttlSeconds,
    });

    return {
      accessToken,
      expiresInSeconds: ttlSeconds,
      user: this.toUserSummary(user),
    };
  }

  private toUserSummary(user: UserRecord): UserSummary {
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      createdAt: user.createdAt.toISOString(),
    };
  }

  private generateOpaqueRefreshToken(): string {
    return randomBytes(48).toString('base64url');
  }

  private hashRefreshToken(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }

  private computeRefreshExpiry(): Date {
    const ttlDays = this.configService.get('REFRESH_TOKEN_TTL_DAYS', { infer: true });
    return new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
  }
}
