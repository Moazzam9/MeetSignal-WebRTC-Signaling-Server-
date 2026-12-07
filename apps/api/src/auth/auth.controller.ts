import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { AuthTokenResponse, DemoConfigResponse, UserSummary } from '@meetsignal/shared';
import type { CookieOptions, Request, Response } from 'express';
import type { EnvConfig } from '../config/env';
import { REFRESH_COOKIE_NAME, type AuthenticatedUser } from './auth.constants';
import { AuthService, type RequestClientMeta } from './auth.service';
import { CurrentUser } from './decorators/current-user.decorator';
import { Public } from './decorators/public.decorator';
import { ChangePasswordDto } from './dto/change-password.dto';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService<EnvConfig, true>,
  ) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('register')
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenResponse> {
    const session = await this.authService.register(dto, this.extractMeta(req));
    this.setRefreshCookie(res, session.refreshToken, session.refreshExpiresAt);
    return session.response;
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenResponse> {
    const session = await this.authService.login(dto, this.extractMeta(req));
    this.setRefreshCookie(res, session.refreshToken, session.refreshExpiresAt);
    return session.response;
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @Post('refresh')
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenResponse> {
    const rawCookie = this.readRefreshCookie(req);
    try {
      const session = await this.authService.refresh(rawCookie, this.extractMeta(req));
      this.setRefreshCookie(res, session.refreshToken, session.refreshExpiresAt);
      return session.response;
    } catch (error: unknown) {
      this.clearRefreshCookie(res);
      throw error;
    }
  }

  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Post('logout')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const rawCookie = this.readRefreshCookie(req);
    await this.authService.logout(rawCookie);
    this.clearRefreshCookie(res);
  }

  @HttpCode(HttpStatus.NO_CONTENT)
  @Post('logout-all')
  async logoutAll(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    await this.authService.logoutAll(user.id);
    this.clearRefreshCookie(res);
  }

  @Get('me')
  async me(@CurrentUser() user: AuthenticatedUser | undefined): Promise<UserSummary> {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    return this.authService.getProfile(user.id);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @Get('demo-config')
  getDemoConfig(): DemoConfigResponse {
    return this.authService.getDemoConfig();
  }

  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Post('change-password')
  async changePassword(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: ChangePasswordDto,
  ): Promise<void> {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    await this.authService.changePassword(user.id, dto);
  }

  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Patch('me')
  async updateProfile(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: UpdateProfileDto,
  ): Promise<UserSummary> {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    return this.authService.updateProfile(user.id, dto);
  }

  @HttpCode(HttpStatus.NO_CONTENT)
  @Delete('me')
  async deleteAccount(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    await this.authService.deleteAccount(user.id);
    this.clearRefreshCookie(res);
  }

  private extractMeta(req: Request): RequestClientMeta {
    const userAgentHeader = req.headers['user-agent'];
    const meta: RequestClientMeta = {};
    if (req.ip) {
      meta.ipAddress = req.ip;
    }
    if (typeof userAgentHeader === 'string' && userAgentHeader.length > 0) {
      meta.userAgent = userAgentHeader.slice(0, 256);
    }
    return meta;
  }

  private readRefreshCookie(req: Request): string | undefined {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const raw = cookies?.[REFRESH_COOKIE_NAME];
    return typeof raw === 'string' ? raw : undefined;
  }

  private cookieBaseOptions(): CookieOptions {
    const secure = this.configService.get('COOKIE_SECURE', { infer: true });
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure,
      path: '/auth',
    };
  }

  private setRefreshCookie(res: Response, token: string, expiresAt: Date): void {
    res.cookie(REFRESH_COOKIE_NAME, token, {
      ...this.cookieBaseOptions(),
      expires: expiresAt,
    });
  }

  private clearRefreshCookie(res: Response): void {
    res.clearCookie(REFRESH_COOKIE_NAME, this.cookieBaseOptions());
  }
}
