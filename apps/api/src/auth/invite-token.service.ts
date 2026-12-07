import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { EnvConfig } from '../config/env';

export interface SignedInvitePayload {
  v: 1;
  rid: string;
  slug: string;
  role: 'PARTICIPANT';
  iat: number;
  exp: number;
  jti: string;
}

@Injectable()
export class InviteTokenService {
  constructor(private readonly configService: ConfigService<EnvConfig, true>) {}

  signInvite(params: { roomId: string; slug: string; expiresInSeconds: number }): {
    inviteToken: string;
    expiresAt: Date;
    jti: string;
  } {
    const nowSec = Math.floor(Date.now() / 1000);
    const expSec = nowSec + params.expiresInSeconds;
    const payload: SignedInvitePayload = {
      v: 1,
      rid: params.roomId,
      slug: params.slug,
      role: 'PARTICIPANT',
      iat: nowSec,
      exp: expSec,
      jti: randomUUID(),
    };

    const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = this.computeSignature(encodedPayload);
    return {
      inviteToken: `${encodedPayload}.${signature}`,
      expiresAt: new Date(expSec * 1000),
      jti: payload.jti,
    };
  }

  verifyInvite(token: string, expectedSlug?: string): SignedInvitePayload {
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new UnauthorizedException('Invalid invite token format');
    }

    const [encodedPayload, providedSig] = parts;
    const expectedSig = this.computeSignature(encodedPayload);
    const providedBuf = Buffer.from(providedSig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');

    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      throw new UnauthorizedException('Invalid invite token signature');
    }

    let parsed: unknown;
    try {
      const json = Buffer.from(encodedPayload, 'base64url').toString('utf8');
      parsed = JSON.parse(json) as unknown;
    } catch {
      throw new UnauthorizedException('Malformed invite token payload');
    }

    if (!this.isValidPayload(parsed)) {
      throw new UnauthorizedException('Invalid invite token claims');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSec) {
      throw new UnauthorizedException('Invite token has expired');
    }

    if (expectedSlug !== undefined && parsed.slug !== expectedSlug) {
      throw new UnauthorizedException('Invite token does not match this room');
    }

    return parsed;
  }

  private computeSignature(encodedPayload: string): string {
    const secret = this.configService.get('INVITE_SIGNING_SECRET', { infer: true });
    return createHmac('sha256', secret).update(encodedPayload).digest('base64url');
  }

  private isValidPayload(value: unknown): value is SignedInvitePayload {
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    const record = value as Record<string, unknown>;
    return (
      record['v'] === 1 &&
      typeof record['rid'] === 'string' &&
      record['rid'].length > 0 &&
      typeof record['slug'] === 'string' &&
      record['slug'].length > 0 &&
      record['role'] === 'PARTICIPANT' &&
      typeof record['iat'] === 'number' &&
      typeof record['exp'] === 'number' &&
      typeof record['jti'] === 'string'
    );
  }
}
