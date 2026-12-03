import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import { hasZodFastifySchemaValidationErrors, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { sql } from 'kysely';
import type { Config } from '../config.js';
import type { Services } from '../container.js';
import type { Db } from '../db/database.js';
import { AppError } from '../domain/errors.js';
import { ordersRoutes } from '../modules/orders/orders.routes.js';
import { demoRoutes, productsRoutes } from '../modules/products/products.routes.js';

export async function buildApp(deps: {
  db: Db;
  services: Services;
  config: Pick<Config, 'CORS_ORIGIN' | 'LOG_LEVEL' | 'DEMO_ENDPOINTS' | 'NODE_ENV'>;
}): Promise<FastifyInstance> {
  const { db, services, config } = deps;
  const app = Fastify({
    logger: config.NODE_ENV === 'test' ? false : { level: config.LOG_LEVEL },
    // Propagate an upstream request id (from a load balancer) or generate one, for log correlation.
    requestIdHeader: 'x-request-id',
    genReqId: () => crypto.randomUUID(),
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cors, { origin: config.CORS_ORIGIN.split(',') });

  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });

  // One consistent error shape: { error: { code, message, details? } }
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.httpStatus).send({ error: { code: error.code, message: error.message, details: error.details } });
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'The request is invalid.',
          details: { issues: error.validation.map((v) => ({ path: v.instancePath, message: v.message })) },
        },
      });
    }
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (statusCode && statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({ error: { code: 'BAD_REQUEST', message: (error as Error).message } });
    }
    req.log.error({ err: error }, 'unhandled error');
    return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' } });
  });

  // Liveness: the process is up. Readiness: it can serve traffic (DB reachable).
  app.get('/health/live', async () => ({ status: 'ok' }));
  app.get('/health/ready', async (_req, reply) => {
    try {
      await sql`select 1`.execute(db);
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  await app.register(
    async (api) => {
      await api.register(productsRoutes(db));
      await api.register(ordersRoutes(services));
      if (config.DEMO_ENDPOINTS) await api.register(demoRoutes(db));
    },
    { prefix: '/api' },
  );

  return app;
}
