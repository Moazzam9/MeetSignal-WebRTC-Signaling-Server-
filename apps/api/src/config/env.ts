import { z } from 'zod';
import { DEMO_ACCOUNTS, type DemoPasswordEnvKey } from './demo';

const postgresUrlSchema = z
  .string()
  .trim()
  .min(1, 'must not be empty')
  .refine(
    (val) => val.startsWith('postgres://') || val.startsWith('postgresql://'),
    'must start with postgres:// or postgresql://',
  );

const optionalRedisUrlSchema = z
  .string()
  .trim()
  .optional()
  .transform((val) => (val && val.length > 0 ? val : undefined))
  .refine(
    (val) => val === undefined || val.startsWith('redis://') || val.startsWith('rediss://'),
    'must start with redis:// or rediss:// when set',
  );

const booleanStringSchema = (defaultVal: boolean) =>
  z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((val) => {
      if (val === undefined) return defaultVal;
      return typeof val === 'boolean' ? val : val === 'true';
    });

const optionalSecretSchema = (minLen: number) =>
  z
    .string()
    .trim()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined))
    .refine(
      (val) => val === undefined || val.length >= minLen,
      `must be at least ${String(minLen)} characters long when set`,
    );

const optionalCsvSchema = z
  .string()
  .trim()
  .optional()
  .transform((val) => (val && val.length > 0 ? val : undefined));

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  CORS_ORIGIN: z.string().trim().min(1).default('http://localhost:5173'),
  DATABASE_URL: postgresUrlSchema,
  DIRECT_URL: postgresUrlSchema.optional(),
  REDIS_URL: optionalRedisUrlSchema,
  READINESS_TIMEOUT_MS: z.coerce.number().int().min(250).max(15000).default(5000),
  JWT_ACCESS_SECRET: z
    .string()
    .trim()
    .min(32, 'must be at least 32 characters long for HS256 signing'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  INVITE_SIGNING_SECRET: z
    .string()
    .trim()
    .min(32, 'must be at least 32 characters long for HMAC invite signing'),
  COOKIE_SECURE: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
  THROTTLE_TTL_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  THROTTLE_LIMIT: z.coerce.number().int().min(5).max(1000).default(60),
  SIGNALING_RECONNECT_GRACE_MS: z.coerce.number().int().min(50).max(60000).default(15000),
  SIGNALING_SESSION_TTL_MS: z.coerce.number().int().min(200).max(600000).default(60000),
  SIGNALING_CLEANUP_INTERVAL_MS: z.coerce.number().int().min(50).max(60000).default(10000),
  SIGNALING_RATE_LIMIT_MAX: z.coerce.number().int().min(3).max(500).default(30),
  SIGNALING_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(250).max(60000).default(5000),
  STUN_URLS: z.string().trim().min(1).default('stun:stun.l.google.com:19302'),
  TURN_URLS: optionalCsvSchema,
  TURN_SECRET: optionalSecretSchema(16),
  TURN_USERNAME: z
    .string()
    .trim()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
  TURN_CREDENTIAL: optionalSecretSchema(8),
  TURN_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(600),
  METRICS_TOKEN: optionalSecretSchema(16),
  DEMO_MODE: booleanStringSchema(false),
  DEMO_HOST_PASSWORD: optionalSecretSchema(8),
  DEMO_MODERATOR_PASSWORD: optionalSecretSchema(8),
  DEMO_GUEST_PASSWORD: optionalSecretSchema(8),
  MAX_ROOMS_PER_USER: z.coerce.number().int().min(1).max(1000).default(10),
  MAX_TOTAL_VISITOR_ROOMS: z.coerce.number().int().min(1).max(100000).default(100),
  VISITOR_ROOM_TTL_SECONDS: z.coerce.number().int().min(300).max(86400).default(7200),
  ROOM_CREATE_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(1000).default(30),
  ROOM_CLEANUP_INTERVAL_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
});

export interface EnvConfig {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  LOG_LEVEL: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
  CORS_ORIGIN: string;
  DATABASE_URL: string;
  DIRECT_URL?: string | undefined;
  REDIS_URL?: string | undefined;
  READINESS_TIMEOUT_MS: number;
  JWT_ACCESS_SECRET: string;
  JWT_ACCESS_TTL_SECONDS: number;
  REFRESH_TOKEN_TTL_DAYS: number;
  INVITE_SIGNING_SECRET: string;
  COOKIE_SECURE: boolean;
  THROTTLE_TTL_MS: number;
  THROTTLE_LIMIT: number;
  SIGNALING_RECONNECT_GRACE_MS: number;
  SIGNALING_SESSION_TTL_MS: number;
  SIGNALING_CLEANUP_INTERVAL_MS: number;
  SIGNALING_RATE_LIMIT_MAX: number;
  SIGNALING_RATE_LIMIT_WINDOW_MS: number;
  STUN_URLS: string;
  TURN_URLS?: string | undefined;
  TURN_SECRET?: string | undefined;
  TURN_USERNAME?: string | undefined;
  TURN_CREDENTIAL?: string | undefined;
  TURN_TTL_SECONDS: number;
  METRICS_TOKEN?: string | undefined;
  DEMO_MODE: boolean;
  DEMO_HOST_PASSWORD?: string | undefined;
  DEMO_MODERATOR_PASSWORD?: string | undefined;
  DEMO_GUEST_PASSWORD?: string | undefined;
  MAX_ROOMS_PER_USER: number;
  MAX_TOTAL_VISITOR_ROOMS: number;
  VISITOR_ROOM_TTL_SECONDS: number;
  ROOM_CREATE_RATE_LIMIT_PER_MINUTE: number;
  ROOM_CLEANUP_INTERVAL_MS: number;
}

/**
 * Validates raw environment variables at application startup and fails fast on errors
 * without printing secret values.
 */
export function validateEnv(rawEnv: Record<string, unknown>): EnvConfig {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }

  const cookieSecureParsed = booleanStringSchema(parsed.data.NODE_ENV === 'production').safeParse(
    parsed.data.COOKIE_SECURE,
  );
  if (!cookieSecureParsed.success) {
    throw new Error('Invalid environment configuration: COOKIE_SECURE: must be "true" or "false"');
  }

  if (parsed.data.NODE_ENV === 'production' && !parsed.data.METRICS_TOKEN) {
    throw new Error(
      'Invalid environment configuration: METRICS_TOKEN: must be set when NODE_ENV is production',
    );
  }

  if (parsed.data.NODE_ENV === 'production') {
    assertProductionDemoCredentialsSafe(parsed.data);
  }

  return {
    ...parsed.data,
    COOKIE_SECURE: cookieSecureParsed.data,
  };
}

/**
 * Refuses to boot production with the local-only demo credentials. Demo mode in
 * production is only allowed when DEMO_MODE is enabled and every demo password
 * is supplied through an environment variable with a non-default value.
 */
function assertProductionDemoCredentialsSafe(data: {
  DEMO_MODE: boolean;
  DEMO_HOST_PASSWORD?: string | undefined;
  DEMO_MODERATOR_PASSWORD?: string | undefined;
  DEMO_GUEST_PASSWORD?: string | undefined;
}): void {
  if (!data.DEMO_MODE) {
    return;
  }

  const unsafeKeys: DemoPasswordEnvKey[] = DEMO_ACCOUNTS.filter((account) => {
    const value = data[account.passwordEnvKey];
    return typeof value !== 'string' || value.length === 0 || value === account.defaultPassword;
  }).map((account) => account.passwordEnvKey);

  if (unsafeKeys.length > 0) {
    throw new Error(
      `Invalid environment configuration: DEMO_MODE is enabled in production but ${unsafeKeys.join(', ')} must be set to non-default secrets from the environment (refusing to boot with local demo defaults)`,
    );
  }
}
