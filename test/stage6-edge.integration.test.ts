import crypto from 'node:crypto';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { JwksKey } from '@ffapp/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { GwCircuitBreaker } from '../src/common/circuit-breaker';
import { BlClient } from '../src/client/bl.client';
import { parseGwEnv } from '../src/config/env.schema';
import { createGatewayApp } from '../src/main';

function signEdJwt(privateKey: crypto.KeyObject, kid: string, payload: Record<string, unknown>): string {
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid })).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const input = `${headerB64}.${payloadB64}`;
  const sig = crypto.sign(null, Buffer.from(input, 'utf8'), privateKey).toString('base64url');
  return `${input}.${sig}`;
}

describe('Gateway (-gw) Stage 6 Observability, Force-Update 426, Circuit Breaker & Ops', () => {
  let mockBlServer: http.Server;
  let gwApp: NestFastifyApplication;
  let mockPort = 0;
  let simulate500 = false;
  let minWebVersion = '1.0.0';
  const expectedToken = 'test-internal-service-token-123456';
  const k1 = crypto.generateKeyPairSync('ed25519');
  const jwk: JwksKey = {
    kty: 'OKP',
    crv: 'Ed25519',
    alg: 'EdDSA',
    use: 'sig',
    kid: 'kid-s6',
    x: (k1.publicKey.export({ format: 'jwk' }) as { x?: string }).x ?? '',
  };

  beforeAll(async () => {
    mockBlServer = http.createServer((req, res) => {
      if (req.headers['x-internal-service-token'] !== expectedToken) {
        res.writeHead(401);
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        if (simulate500 && req.url === '/internal/v1/meta') {
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message: 'Simulated upstream 502' }));
          return;
        }
        if (req.url === '/internal/v1/jwks') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ keys: [jwk] }));
          return;
        }
        if (req.url?.startsWith('/internal/v1/config')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              maintenance_mode: false,
              feature_flags: { observability_enabled: true },
              min_client_versions: {
                web: minWebVersion,
                desktop: '1.0.0',
                ios: '1.0.0',
                android: '1.0.0',
              },
              legal_versions: { terms: '2026-01', privacy: '2026-01' },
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
              version: '1.0.0',
              stage: 'stage-6',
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
        if (req.url === '/internal/v1/admin/min-versions' && req.method === 'PUT') {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { web?: string };
          if (parsed.web) minWebVersion = parsed.web;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              web: minWebVersion,
              desktop: '1.0.0',
              ios: '1.0.0',
              android: '1.0.0',
            }),
          );
          return;
        }
        if (req.url === '/internal/v1/admin/flags' && req.method === 'GET') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              flags: [{ key: 'observability_enabled', enabled: true, rollout_percent: 100 }],
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise<void>((resolve) => mockBlServer.listen(0, '127.0.0.1', resolve));
    mockPort = (mockBlServer.address() as { port: number }).port;
    const env = parseGwEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      APP_VERSION: '1.0.0',
      BL_BASE_URL: `http://127.0.0.1:${mockPort}`,
      REDIS_URL: 'redis://127.0.0.1:6379',
      INTERNAL_SERVICE_TOKEN: expectedToken,
      CORS_ALLOWED_ORIGINS: 'http://127.0.0.1:3000',
    });

    gwApp = await createGatewayApp(env, {
      redisPing: { ping: async () => ({ status: 'ok', latency_ms: 1 }) },
      rateLimiter: { consume: async () => ({ allowed: true, remaining: 99, retryAfterSec: 60 }) },
    });
    await gwApp.init();
    await gwApp.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await gwApp?.close();
    await new Promise<void>((resolve) => mockBlServer?.close(() => resolve()));
  });

  it('enforces 426 UPGRADE_REQUIRED for outdated clients while exempting meta, config, and admin routes (FR-SUP-006)', async () => {
    const token = signEdJwt(k1.privateKey, 'kid-s6', {
      sub: '00000000-0000-7000-8000-000000000001',
      sid: '00000000-0000-7000-8000-000000000901',
      is_admin: true,
      exp: Math.floor(Date.now() / 1000) + 600,
    });

    const blocked = await gwApp.inject({
      method: 'GET',
      url: '/api/v1/workspaces',
      headers: {
        authorization: `Bearer ${token}`,
        'x-client-platform': 'web',
        'x-client-version': '0.4.0',
      },
    });
    expect(blocked.statusCode).toBe(426);
    expect(blocked.json().error_code).toBe('UPGRADE_REQUIRED');

    const allowed = await gwApp.inject({
      method: 'GET',
      url: '/api/v1/workspaces',
      headers: {
        authorization: `Bearer ${token}`,
        'x-client-platform': 'web',
        'x-client-version': '1.0.0',
      },
    });
    expect(allowed.statusCode).toBe(200);

    const exemptedConfig = await gwApp.inject({
      method: 'GET',
      url: '/api/v1/config',
      headers: {
        'x-client-platform': 'web',
        'x-client-version': '0.1.0',
      },
    });
    expect(exemptedConfig.statusCode).toBe(200);

    const adminPut = await gwApp.inject({
      method: 'PUT',
      url: '/api/v1/admin/min-versions',
      headers: {
        authorization: `Bearer ${token}`,
        'x-client-platform': 'web',
        'x-client-version': '0.1.0',
      },
      payload: { web: '1.2.0', desktop: '1.0.0', ios: '1.0.0', android: '1.0.0' },
    });
    expect(adminPut.statusCode).toBe(200);
    expect(adminPut.json().web).toBe('1.2.0');

    const nowBlocked = await gwApp.inject({
      method: 'GET',
      url: '/api/v1/workspaces',
      headers: {
        authorization: `Bearer ${token}`,
        'x-client-platform': 'web',
        'x-client-version': '1.0.0',
      },
    });
    expect(nowBlocked.statusCode).toBe(426);

    // Reset minWebVersion back to 1.0.0
    await gwApp.inject({
      method: 'PUT',
      url: '/api/v1/admin/min-versions',
      headers: { authorization: `Bearer ${token}` },
      payload: { web: '1.0.0', desktop: '1.0.0', ios: '1.0.0', android: '1.0.0' },
    });
  });

  it('serves Prometheus metrics on GET /metrics after handling traffic (NFR-OBS-001)', async () => {
    const metaRes = await gwApp.inject({ method: 'GET', url: '/api/v1/meta' });
    expect(metaRes.statusCode).toBe(200);

    const metricsRes = await gwApp.inject({ method: 'GET', url: '/metrics' });
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.headers['content-type']).toContain('text/plain');
    expect(metricsRes.body).toContain('gw_http_requests_total');
    expect(metricsRes.body).toContain('gw_bl_circuit_breaker_state 0');
    expect(metricsRes.body).toContain('gw_process_resident_memory_bytes');
  });

  it('forwards Stage 6 admin/ops endpoints cleanly', async () => {
    const token = signEdJwt(k1.privateKey, 'kid-s6', {
      sub: '00000000-0000-7000-8000-000000000001',
      sid: '00000000-0000-7000-8000-000000000901',
      is_admin: true,
      exp: Math.floor(Date.now() / 1000) + 600,
    });

    const flagsRes = await gwApp.inject({
      method: 'GET',
      url: '/api/v1/admin/flags',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(flagsRes.statusCode).toBe(200);
    expect(flagsRes.json().flags[0].key).toBe('observability_enabled');

    const replayRes = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/replays',
      headers: { authorization: `Bearer ${token}` },
      payload: { events: [{ type: 'click', target: 'button#save', ts_offset_ms: 120 }] },
    });
    expect(replayRes.statusCode).toBe(201);
  });

  it('opens outbound circuit breaker after 5xx storm and recovers via half_open -> closed (NFR-REL-003)', async () => {
    let fakeNow = 1000;
    const breaker = new GwCircuitBreaker(3, 5000, () => fakeNow);
    const client = new BlClient({
      baseUrl: `http://127.0.0.1:${mockPort}`,
      internalToken: expectedToken,
      circuitBreaker: breaker,
    });

    try {
      simulate500 = true;
      await expect(client.getMeta()).rejects.toThrow();
      expect(client.getCircuitState()).toBe('closed');
      await expect(client.getMeta()).rejects.toThrow();
      await expect(client.getMeta()).rejects.toThrow();
      expect(client.getCircuitState()).toBe('open');
      expect(client.getCircuitStateNumeric()).toBe(1);

      // Immediate call fast-fails while open
      await expect(client.getMeta()).rejects.toThrow(/circuit breaker is open/i);

      // Advance clock past window -> half_open -> closed after success
      fakeNow += 6000;
      simulate500 = false;
      expect(client.getCircuitState()).toBe('half_open');
      const recovered = await client.getMeta();
      expect(recovered.stage).toBe('stage-6');
      expect(client.getCircuitState()).toBe('closed');
    } finally {
      simulate500 = false;
      await client.onModuleDestroy();
    }
  });
});
