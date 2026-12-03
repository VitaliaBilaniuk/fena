import { z } from 'zod';

const boolFromEnv = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().default('postgres://fena:fena@localhost:5432/fena'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  ORDER_PAYMENT_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  EMAIL_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0.3),
  REFUND_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0.2),
  REFUND_PROCESSING_DELAY_MS: z.coerce.number().int().min(0).default(1500),
  DEMO_ENDPOINTS: boolFromEnv.default(true),
});

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    // Fail fast on misconfiguration instead of running with surprising values.
    throw new Error(`Invalid configuration: ${z.prettifyError(parsed.error)}`);
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.DEMO_ENDPOINTS) {
    throw new Error('DEMO_ENDPOINTS must not be enabled in production');
  }
  return parsed.data;
}
