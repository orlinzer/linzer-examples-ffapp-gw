import 'reflect-metadata';
import fastifyCookie from '@fastify/cookie';
import fastifyCors from '@fastify/cors';
import fastifyHelmet from '@fastify/helmet';
import fastifyWebsocket from '@fastify/websocket';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Logger } from 'nestjs-pino';
import { AppModule, type AppModuleOverrides } from './app.module';
import { parseGwEnv, type GwEnv } from './config/env.schema';
import { RealtimeService } from './modules/realtime/realtime.service';
import { buildOpenApiDocument } from './openapi';

export async function createGatewayApp(
  envInput?: GwEnv,
  overrides?: AppModuleOverrides,
): Promise<NestFastifyApplication> {
  const env = envInput ?? parseGwEnv(process.env);
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(env, overrides),
    new FastifyAdapter({ bodyLimit: 10_485_760 }),
    { bufferLogs: true },
  );

  if (env.NODE_ENV !== 'test') {
    app.useLogger(app.get(Logger));
  }
  app.enableShutdownHooks();

  const allowedOrigins = env.CORS_ALLOWED_ORIGINS.split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  await app.register(fastifyCookie);
  await app.register(fastifyWebsocket);
  await app.register(fastifyHelmet, {
    contentSecurityPolicy: false,
    frameguard: { action: 'deny' },
  });
  await app.register(fastifyCors, {
    origin: allowedOrigins,
    credentials: true,
  });

  const fastify = app.getHttpAdapter().getInstance();
  fastify.addContentTypeParser(
    ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf', 'application/octet-stream', 'text/plain', 'text/markdown'],
    { parseAs: 'buffer' },
    (_req: unknown, body: Buffer, done: (err: Error | null, value?: Buffer) => void) => {
      done(null, body);
    },
  );
  app.get(RealtimeService).registerWsRoute(fastify);
  const openApiDoc = buildOpenApiDocument(app, env.APP_VERSION);
  fastify.get('/api/v1/openapi.json', async () => openApiDoc);

  return app;
}

async function bootstrap() {
  const env = parseGwEnv(process.env);
  const app = await createGatewayApp(env);
  await app.listen(env.PORT, '0.0.0.0');
}

if (require.main === module) {
  void bootstrap();
}
