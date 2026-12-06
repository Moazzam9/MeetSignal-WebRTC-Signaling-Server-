import { validateEnv } from './env';

describe('validateEnv', () => {
  const validBase = {
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/meetsignal?sslmode=require',
  };

  it('applies defaults for optional variables', () => {
    const config = validateEnv(validBase);
    expect(config.NODE_ENV).toBe('development');
    expect(config.PORT).toBe(3001);
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.CORS_ORIGIN).toBe('http://localhost:5173');
    expect(config.REDIS_URL).toBeUndefined();
    expect(config.READINESS_TIMEOUT_MS).toBe(5000);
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
    expect(() => validateEnv({ DATABASE_URL: 'mysql://localhost/db' })).toThrow(/DATABASE_URL/);
  });

  it('throws when REDIS_URL has an invalid protocol', () => {
    expect(() => validateEnv({ ...validBase, REDIS_URL: 'http://localhost:6379' })).toThrow(
      /REDIS_URL/,
    );
  });
});
