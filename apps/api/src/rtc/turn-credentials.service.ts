import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { IceServerConfig, IceServersResponse } from '@meetsignal/shared';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { EnvConfig } from '../config/env';

const TURN_USERNAME_REGEX = /^(\d{9,13}):([a-zA-Z0-9._:-]{2,128})$/;

@Injectable()
export class TurnCredentialsService {
  constructor(private readonly configService: ConfigService<EnvConfig, true>) {}

  issueIceServers(subjectId: string, nowMs = Date.now()): IceServersResponse {
    const stunRaw = this.configService.get('STUN_URLS', { infer: true });
    const stunUrls = this.parseUrls(stunRaw);
    const turnRaw = this.configService.get('TURN_URLS', { infer: true });
    const turnSecret = this.configService.get('TURN_SECRET', { infer: true });
    const turnUsername = this.configService.get('TURN_USERNAME', { infer: true });
    const turnCredential = this.configService.get('TURN_CREDENTIAL', { infer: true });
    const ttlSeconds = this.configService.get('TURN_TTL_SECONDS', { infer: true });

    const iceServers: IceServerConfig[] = [];
    if (stunUrls.length > 0) {
      iceServers.push({ urls: stunUrls.length === 1 ? (stunUrls[0] ?? '') : stunUrls });
    }

    const expiresAtUnix = Math.floor(nowMs / 1000) + ttlSeconds;
    const expiresAt = new Date(expiresAtUnix * 1000).toISOString();

    const turnUrls = turnRaw ? this.parseUrls(turnRaw) : [];
    const hasStaticCredentials = Boolean(turnUsername && turnCredential);
    const turnConfigured = turnUrls.length > 0 && (Boolean(turnSecret) || hasStaticCredentials);

    if (turnUrls.length > 0 && turnSecret) {
      const safeSubject = subjectId.replace(/[^a-zA-Z0-9._:-]/g, '_').slice(0, 64) || 'peer';
      const username = `${String(expiresAtUnix)}:${safeSubject}`;
      const credential = createHmac('sha1', turnSecret).update(username).digest('base64');

      iceServers.push({
        urls: turnUrls.length === 1 ? (turnUrls[0] ?? '') : turnUrls,
        username,
        credential,
      });
    } else if (turnUrls.length > 0 && hasStaticCredentials) {
      iceServers.push({
        urls: turnUrls.length === 1 ? (turnUrls[0] ?? '') : turnUrls,
        username: turnUsername ?? '',
        credential: turnCredential ?? '',
      });
    }

    return {
      iceServers,
      ttlSeconds,
      expiresAt,
      turnConfigured,
    };
  }

  /**
   * Verifies time-limited TURN REST credentials using constant-time HMAC comparison
   * and enforces timestamp expiration.
   */
  verifyTurnCredentials(
    username: string,
    credential: string,
    nowMs = Date.now(),
  ): { valid: true; subjectId: string; expiresAtUnix: number } {
    const turnSecret = this.configService.get('TURN_SECRET', { infer: true });
    if (!turnSecret) {
      throw new UnauthorizedException('TURN secret is not configured');
    }

    const match = TURN_USERNAME_REGEX.exec(username);
    if (!match?.[1] || !match[2]) {
      throw new UnauthorizedException('Malformed TURN credential username');
    }

    const expiresAtUnix = Number.parseInt(match[1], 10);
    const subjectId = match[2];

    const expected = createHmac('sha1', turnSecret).update(username).digest('base64');
    const providedBuf = Buffer.from(credential, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');

    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      throw new UnauthorizedException('Invalid TURN credentials');
    }

    const nowUnix = Math.floor(nowMs / 1000);
    if (expiresAtUnix <= nowUnix) {
      throw new UnauthorizedException('TURN credentials have expired');
    }

    return { valid: true, subjectId, expiresAtUnix };
  }

  private parseUrls(raw: string): string[] {
    return raw
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
}
