import { z } from 'zod';

export const GwEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1024).max(65535).default(4000),
  APP_VERSION: z.string().min(1).default('0.1.0'),
  BL_BASE_URL: z.string().url(),
  INTERNAL_SERVICE_TOKEN: z.string().min(16),
  REDIS_URL: z.string().min(1),
  CORS_ALLOWED_ORIGINS: z
    .string()
    .default('https://localhost:8443,http://127.0.0.1:3000,http://127.0.0.1:5173'),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type GwEnv = z.infer<typeof GwEnvSchema>;

export function parseGwEnv(rawEnv: Record<string, string | undefined>): GwEnv {
  const result = GwEnvSchema.safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid linzer-examples-ffapp-gw environment configuration: ${details}`);
  }
  return result.data;
}
