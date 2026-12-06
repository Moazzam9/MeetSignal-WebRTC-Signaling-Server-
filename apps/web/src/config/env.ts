import { z } from 'zod';

const webEnvSchema = z.object({
  VITE_API_URL: z
    .string()
    .trim()
    .default('http://localhost:3001')
    .transform((value) => value.replace(/\/+$/, ''))
    .refine(
      (value) => value.startsWith('http://') || value.startsWith('https://'),
      'VITE_API_URL must start with http:// or https://',
    ),
});

export type WebEnvConfig = z.infer<typeof webEnvSchema>;

export function validateWebEnv(rawEnv: Record<string, unknown>): WebEnvConfig {
  const parsed = webEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid frontend environment configuration: ${details}`);
  }
  return parsed.data;
}

export const webEnv = validateWebEnv(import.meta.env);
