import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { validateEnv, type EnvConfig } from '../config/env';
import { TurnCredentialsService } from './turn-credentials.service';

describe('TurnCredentialsService', () => {
  function createService(overrides: Record<string, string> = {}): TurnCredentialsService {
    const config = validateEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'fatal',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/meetsignal',
      JWT_ACCESS_SECRET: 'unit-test-jwt-access-secret-min-32-chars!',
      INVITE_SIGNING_SECRET: 'unit-test-invite-signing-secret-32-chars!',
      STUN_URLS: 'stun:stun.l.google.com:19302',
      ...overrides,
    });
    return new TurnCredentialsService(new ConfigService<EnvConfig, true>(config));
  }

  it('returns STUN-only config when TURN provider is not configured', () => {
    const service = createService();
    const res = service.issueIceServers('u_123', 1_700_000_000_000);

    expect(res.turnConfigured).toBe(false);
    expect(res.iceServers).toEqual([{ urls: 'stun:stun.l.google.com:19302' }]);
  });

  it('issues time-limited HMAC TURN credentials and validates them before expiry', () => {
    const service = createService({
      TURN_URLS: 'turn:turn.meetsignal.test:3478?transport=udp,turns:turn.meetsignal.test:5349',
      TURN_SECRET: 'super-secret-turn-shared-key-1234',
      TURN_TTL_SECONDS: '300',
    });

    const issuedAtMs = 1_700_000_000_000;
    const issued = service.issueIceServers('user-alice', issuedAtMs);

    expect(issued.turnConfigured).toBe(true);
    expect(issued.ttlSeconds).toBe(300);
    expect(issued.iceServers).toHaveLength(2);

    const turnEntry = issued.iceServers[1];
    expect(turnEntry?.username).toBe('1700000300:user-alice');
    expect(typeof turnEntry?.credential).toBe('string');

    const verified = service.verifyTurnCredentials(
      turnEntry?.username ?? '',
      turnEntry?.credential ?? '',
      issuedAtMs + 60_000,
    );
    expect(verified).toEqual({
      valid: true,
      subjectId: 'user-alice',
      expiresAtUnix: 1_700_000_300,
    });
  });

  it('issues static TURN credentials when TURN_USERNAME and TURN_CREDENTIAL are set', () => {
    const service = createService({
      TURN_URLS: 'turn:turn.metered.ca:80?transport=udp,turns:turn.metered.ca:443?transport=tcp',
      TURN_USERNAME: '1736000000:static-user',
      TURN_CREDENTIAL: 'static-turn-credential-value',
    });

    const issued = service.issueIceServers('user-carol', 1_700_000_000_000);

    expect(issued.turnConfigured).toBe(true);
    expect(issued.iceServers).toHaveLength(2);

    const turnEntry = issued.iceServers[1];
    expect(turnEntry?.username).toBe('1736000000:static-user');
    expect(turnEntry?.credential).toBe('static-turn-credential-value');
    expect(turnEntry?.urls).toEqual([
      'turn:turn.metered.ca:80?transport=udp',
      'turns:turn.metered.ca:443?transport=tcp',
    ]);
  });

  it('rejects expired TURN credentials', () => {
    const service = createService({
      TURN_URLS: 'turn:turn.meetsignal.test:3478',
      TURN_SECRET: 'super-secret-turn-shared-key-1234',
      TURN_TTL_SECONDS: '120',
    });

    const issuedAtMs = 1_700_000_000_000;
    const issued = service.issueIceServers('user-bob', issuedAtMs);
    const turnEntry = issued.iceServers[1];

    expect(() =>
      service.verifyTurnCredentials(
        turnEntry?.username ?? '',
        turnEntry?.credential ?? '',
        issuedAtMs + 121_000,
      ),
    ).toThrow(UnauthorizedException);
  });

  it('rejects tampered or malformed TURN credentials', () => {
    const service = createService({
      TURN_URLS: 'turn:turn.meetsignal.test:3478',
      TURN_SECRET: 'super-secret-turn-shared-key-1234',
      TURN_TTL_SECONDS: '300',
    });

    const issued = service.issueIceServers('user-bob', 1_700_000_000_000);
    const turnEntry = issued.iceServers[1];

    expect(() =>
      service.verifyTurnCredentials(
        turnEntry?.username ?? '',
        'tampered-credential==',
        1_700_000_010_000,
      ),
    ).toThrow(UnauthorizedException);

    expect(() =>
      service.verifyTurnCredentials('1700999999:user-bob', turnEntry?.credential ?? ''),
    ).toThrow(UnauthorizedException);

    expect(() =>
      service.verifyTurnCredentials('malformed-username', turnEntry?.credential ?? ''),
    ).toThrow(UnauthorizedException);
  });
});
