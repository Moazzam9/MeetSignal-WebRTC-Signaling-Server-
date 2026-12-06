import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import type { EnvConfig } from '../../config/env';
import {
  ALLOW_GUEST_INVITE_KEY,
  IS_PUBLIC_KEY,
  type AccessTokenPayload,
  type AuthenticatedUser,
} from '../auth.constants';
import type { RequestWithUser } from '../decorators/current-user.decorator';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService<EnvConfig, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const allowGuestInvite = this.reflector.getAllAndOverride<boolean>(ALLOW_GUEST_INVITE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const token = this.extractBearerToken(request);

    if (!token) {
      if (allowGuestInvite) {
        return true;
      }
      throw new UnauthorizedException('Authentication required');
    }

    const secret = this.configService.get('JWT_ACCESS_SECRET', { infer: true });
    try {
      const payload = await this.jwtService.verifyAsync<AccessTokenPayload>(token, { secret });
      const user: AuthenticatedUser = {
        id: payload.sub,
        email: payload.email,
        displayName: payload.displayName,
      };
      request.user = user;
      return true;
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }
  }

  private extractBearerToken(request: Request): string | null {
    const authHeader = request.headers.authorization;
    if (!authHeader) {
      return null;
    }
    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer' || !parts[1]) {
      throw new UnauthorizedException('Invalid authorization header format');
    }
    return parts[1];
  }
}
