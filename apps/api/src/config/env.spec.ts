import { validateEnv } from './env';

describe('validateEnv', () => {
  const validBase = {
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/meetsignal?sslmode=require',
    JWT_ACCESS_SECRET: 'test-jwt-access-secret-minimum-32-chars!!',
    INVITE_SIGNING_SECRET: 'test-invite-signing-secret-min-32-chars!!',
  };

  it('applies defaults for optional variables', () => {
    const config = validateEnv(validBase);
    expect(config.NODE_ENV).toBe('development');
    expect(config.PORT).toBe(3001);
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.CORS_ORIGIN).toBe('http://localhost:5173');
    expect(config.REDIS_URL).toBeUndefined();
    expect(config.READINESS_TIMEOUT_MS).toBe(5000);
    expect(config.JWT_ACCESS_TTL_SECONDS).toBe(900);
    expect(config.REFRESH_TOKEN_TTL_DAYS).toBe(7);
    expect(config.COOKIE_SECURE).toBe(false);
    expect(config.THROTTLE_TTL_MS).toBe(60000);
    expect(config.THROTTLE_LIMIT).toBe(60);
    expect(config.SIGNALING_RECONNECT_GRACE_MS).toBe(15000);
    expect(config.SIGNALING_SESSION_TTL_MS).toBe(60000);
    expect(config.SIGNALING_CLEANUP_INTERVAL_MS).toBe(10000);
    expect(config.SIGNALING_RATE_LIMIT_MAX).toBe(30);
    expect(config.SIGNALING_RATE_LIMIT_WINDOW_MS).toBe(5000);
  });

  it('defaults COOKIE_SECURE to true in production', () => {
    const config = validateEnv({
      ...validBase,
      NODE_ENV: 'production',
      METRICS_TOKEN: 'prod-metrics-secret-token-1234',
    });
    expect(config.COOKIE_SECURE).toBe(true);
  });

  it('throws in production when METRICS_TOKEN is missing', () => {
    expect(() => validateEnv({ ...validBase, NODE_ENV: 'production' })).toThrow(/METRICS_TOKEN/);
  });

  it('treats an empty REDIS_URL as undefined', () => {
    const config = validateEnv({ ...validBase, REDIS_URL: '   ' });
    expect(config.REDIS_URL).toBeUndefined();
  });

  it('accepts a valid rediss:// URL', () => {
    const config = validateEnv({
      ...validBase,
      REDIS_URL: 'rediss://default:secret@example.upstash.io:6379',
    });
    expect(config.REDIS_URL).toBe('rediss://default:secret@example.upstash.io:6379');
  });

  it('throws when DATABASE_URL is missing', () => {
    expect(() => validateEnv({})).toThrow(/Invalid environment configuration/);
  });

  it('throws when DATABASE_URL is not a postgres URL', () => {
    expect(() => validateEnv({ ...validBase, DATABASE_URL: 'mysql://localhost/db' })).toThrow(
      /DATABASE_URL/,
    );
  });

  it('throws when REDIS_URL has an invalid protocol', () => {
    expect(() => validateEnv({ ...validBase, REDIS_URL: 'http://localhost:6379' })).toThrow(
      /REDIS_URL/,
    );
  });

  it('throws when JWT_ACCESS_SECRET or INVITE_SIGNING_SECRET is too short', () => {
    expect(() => validateEnv({ ...validBase, JWT_ACCESS_SECRET: 'short' })).toThrow(
      /JWT_ACCESS_SECRET/,
    );
    expect(() => validateEnv({ ...validBase, INVITE_SIGNING_SECRET: 'short' })).toThrow(
      /INVITE_SIGNING_SECRET/,
    );
  });
});
