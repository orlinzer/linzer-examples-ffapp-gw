import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProblemDetailsSchema, ReadinessResponseSchema, SystemMetaResponseSchema } from '@ffapp/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { parseGwEnv } from '../src/config/env.schema';
import { createGatewayApp } from '../src/main';

describe('Gateway (-gw) HTTP & Internal Contract Integration', () => {
  let mockBlServer: http.Server;
  let mockBlPort = 0;
  let gwApp: NestFastifyApplication;
  const expectedToken = 'test-internal-service-token-123456';

  beforeAll(async () => {
    mockBlServer = http.createServer((req, res) => {
      if (req.headers['x-internal-service-token'] !== expectedToken) {
        res.writeHead(401, { 'content-type': 'application/problem+json' });
        res.end(JSON.stringify({ detail: 'Invalid internal token' }));
        return;
      }

      if (req.url === '/internal/v1/readyz') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ok',
            service: 'linzer-examples-ffapp-bl',
            version: '0.1.0',
            timestamp: new Date().toISOString(),
            checks: { postgres: { status: 'ok', latency_ms: 2 } },
          }),
        );
        return;
      }

      if (req.url === '/internal/v1/meta') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            product: 'Linzer Hub',
            service: 'linzer-examples-ffapp-bl',
            version: '0.1.0',
            stage: 'stage-1',
            environment: 'test',
            architecture: {
              gateway: 'linzer-examples-ffapp-gw',
              business_logic: 'linzer-examples-ffapp-bl',
              shared: 'linzer-examples-ffapp-shared',
              edge_proxy: 'nginx',
            },
            seeded_personas: 6,
            seeded_workspaces: 2,
            timestamp: new Date().toISOString(),
          }),
        );
        return;
      }

      if (req.url === '/internal/v1/config') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            maintenance_mode: false,
            min_client_versions: { web: '0.1.0', desktop: '0.1.0', ios: '0.1.0', android: '0.1.0' },
            legal_versions: { terms: '1.0.0', privacy: '1.0.0' },
            feature_flags: { maintenance_mode: false },
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      mockBlServer.listen(0, '127.0.0.1', () => {
        const addr = mockBlServer.address();
        mockBlPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    const env = parseGwEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      APP_VERSION: '0.1.0',
      BL_BASE_URL: `http://127.0.0.1:${mockBlPort}`,
      INTERNAL_SERVICE_TOKEN: expectedToken,
      REDIS_URL: 'redis://127.0.0.1:6379',
      LOG_LEVEL: 'error',
    });

    gwApp = await createGatewayApp(env, {
      redisPing: { ping: async () => ({ status: 'ok', latency_ms: 1 }) },
    });
    await gwApp.init();
    await gwApp.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await gwApp?.close();
    await new Promise<void>((resolve) => mockBlServer.close(() => resolve()));
  });

  it('serves /healthz, /readyz, /api/v1/meta, and /api/v1/config cleanly via -bl', async () => {
    const health = await gwApp.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json().service).toBe('linzer-examples-ffapp-gw');

    const ready = await gwApp.inject({ method: 'GET', url: '/readyz' });
    expect(ready.statusCode, JSON.stringify(ready.json())).toBe(200);
    expect(ReadinessResponseSchema.parse(ready.json()).checks['postgres']?.status).toBe('ok');

    const meta = await gwApp.inject({ method: 'GET', url: '/api/v1/meta' });
    expect(meta.statusCode).toBe(200);
    expect(SystemMetaResponseSchema.parse(meta.json()).seeded_personas).toBe(6);

    const cfg = await gwApp.inject({ method: 'GET', url: '/api/v1/config' });
    expect(cfg.statusCode).toBe(200);
    expect(cfg.json().maintenance_mode).toBe(false);
  });

  it('serves /.well-known/*, /api/v1/openapi.json, and RFC 9457 404 Problem Details', async () => {
    const sec = await gwApp.inject({ method: 'GET', url: '/.well-known/security.txt' });
    expect(sec.statusCode).toBe(200);
    expect(sec.body).toContain('Contact: mailto:security@linzerhub.local');

    const jwks = await gwApp.inject({ method: 'GET', url: '/.well-known/jwks.json' });
    expect(jwks.statusCode).toBe(200);
    expect(jwks.json()).toEqual({ keys: [] });

    const oas = await gwApp.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(oas.statusCode).toBe(200);
    expect(oas.json().openapi).toBe('3.1.0');
    expect(oas.json().paths['/api/v1/meta']).toBeDefined();

    const missing = await gwApp.inject({ method: 'GET', url: '/api/v1/does-not-exist' });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['content-type']).toContain('application/problem+json');
    expect(ProblemDetailsSchema.parse(missing.json()).error_code).toBe('NOT_FOUND');
  });
});
