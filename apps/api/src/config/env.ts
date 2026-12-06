import { z } from 'zod';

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

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  CORS_ORIGIN: z.string().trim().min(1).default('http://localhost:5173'),
  DATABASE_URL: postgresUrlSchema,
  DIRECT_URL: postgresUrlSchema.optional(),
  REDIS_URL: optionalRedisUrlSchema,
  READINESS_TIMEOUT_MS: z.coerce.number().int().min(250).max(15000).default(5000),
});

export type EnvConfig = z.infer<typeof envSchema>;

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
  return parsed.data;
}
