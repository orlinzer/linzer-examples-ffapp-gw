import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { JwksKey } from '@ffapp/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { parseGwEnv } from '../src/config/env.schema';
import { createGatewayApp } from '../src/main';

function signEdJwt(privateKey: crypto.KeyObject, kid: string, payload: Record<string, unknown>): string {
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid })).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const input = `${headerB64}.${payloadB64}`;
  const sig = crypto.sign(null, Buffer.from(input, 'utf8'), privateKey).toString('base64url');
  return `${input}.${sig}`;
}

describe('Gateway (-gw) Stage 4 Compliance, Webhooks, Deprecation, OpenAPI v1 Compatibility & Admin', () => {
  let mockBlServer: http.Server;
  let gwApp: NestFastifyApplication;
  const expectedToken = 'test-internal-service-token-123456';
  const k1 = crypto.generateKeyPairSync('ed25519');
  const jwk: JwksKey = {
    kty: 'OKP',
    crv: 'Ed25519',
    alg: 'EdDSA',
    use: 'sig',
    kid: 'kid-s4',
    x: ((k1.publicKey.export({ format: 'jwk' }) as { x?: string }).x ?? ''),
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
        if (req.url === '/internal/v1/jwks') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ keys: [jwk] }));
          return;
        }
        if (req.url === '/internal/v1/webhooks/inbound' && req.method === 'POST') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ accepted: true, deduplicated: false, sig: req.headers['x-webhook-signature'] ?? null }));
          return;
        }
        if (req.url?.startsWith('/internal/v1/unsubscribe/')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ unsubscribed: true }));
          return;
        }
        if (req.url === '/internal/v1/dev/simulators/email-bounce') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ deduplicated: false, suppressed: true }));
          return;
        }
        if (req.url === '/internal/v1/admin/moderation') {
          if (req.headers['x-auth-is-admin'] !== 'true') {
            res.writeHead(403, { 'content-type': 'application/problem+json' });
            res.end(JSON.stringify({ error_code: 'FORBIDDEN', message: 'System admin required' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify([]));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise<void>((resolve) => mockBlServer.listen(0, '127.0.0.1', resolve));
    const blPort = (mockBlServer.address() as { port: number }).port;

    const env = parseGwEnv({
      NODE_ENV: 'test',
      PORT: '4004',
      APP_VERSION: '0.4.0',
      BL_BASE_URL: `http://127.0.0.1:${blPort}`,
      INTERNAL_SERVICE_TOKEN: expectedToken,
      REDIS_URL: 'redis://127.0.0.1:6379',
      CORS_ALLOWED_ORIGINS: 'https://localhost:8443',
      LOG_LEVEL: 'fatal',
    });

    gwApp = await createGatewayApp(env, {
      redisPing: { ping: async () => ({ status: 'ok', latency_ms: 1 }) },
    });
    await gwApp.init();
  });

  afterAll(async () => {
    await gwApp.close();
    await new Promise<void>((resolve) => mockBlServer.close(() => resolve()));
  });

  function makeJwt(isAdmin = false): string {
    const now = Math.floor(Date.now() / 1000);
    return signEdJwt(k1.privateKey, jwk.kid, {
      sub: '00000000-0000-7000-8000-000000000003',
      sid: '00000000-0000-7000-8000-000000000701',
      is_admin: isAdmin,
      is_guest: false,
      iat: now,
      exp: now + 900,
    });
  }

  it('exempts signed inbound webhooks & RFC 8058 unsubscribe from cookie CSRF even with session cookies present', async () => {
    const resWebhook = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/webhooks/inbound',
      headers: {
        cookie: 'ffapp_access=stale; ffapp_csrf=abc',
        'x-webhook-signature': 't=1700000000,v1=deadbeef',
      },
      payload: { provider: 'stripe', event_id: 'ev-1' },
    });
    expect(resWebhook.statusCode).toBe(200);
    expect(resWebhook.json().sig).toBe('t=1700000000,v1=deadbeef');

    const resUnsub = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/unsubscribe/u1.sig1',
      headers: {
        cookie: 'ffapp_access=stale; ffapp_csrf=abc',
      },
      payload: {},
    });
    expect(resUnsub.statusCode).toBe(200);
    expect(resUnsub.json().unsubscribed).toBe(true);
  });

  it('emits RFC 8594 Deprecation/Sunset headers on simulator routes and preserves OpenAPI v1 compatibility (TEC-005, NFR-REL-004)', async () => {
    const jwt = makeJwt(false);
    const simRes = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/dev/simulators/email-bounce',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { email: 'bounce@linzerhub.local' },
    });
    expect(simRes.statusCode).toBe(200);
    expect(simRes.headers['deprecation']).toBe('true');
    expect(simRes.headers['sunset']).toBeTruthy();

    const specPath = path.resolve(process.cwd(), 'openapi.json');
    const spec = JSON.parse(fs.readFileSync(specPath, 'utf8')) as { paths: Record<string, unknown> };
    const requiredLegacyPaths = [
      '/healthz',
      '/readyz',
      '/api/v1/meta',
      '/api/v1/auth/login',
      '/api/v1/workspaces',
      '/api/v1/workspaces/{wid}/items',
      '/api/v1/consent',
      '/api/v1/legal/current',
      '/api/v1/notifications',
      '/api/v1/status',
    ];
    for (const p of requiredLegacyPaths) {
      expect(spec.paths[p]).toBeDefined();
    }
  });

  it('blocks non-admin access to Stage 4 moderation queue via BL RFC 9457 error envelope', async () => {
    const memberJwt = makeJwt(false);
    const denied = await gwApp.inject({
      method: 'GET',
      url: '/api/v1/admin/moderation',
      headers: { authorization: `Bearer ${memberJwt}` },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error_code).toBe('FORBIDDEN');

    const adminJwt = makeJwt(true);
    const ok = await gwApp.inject({
      method: 'GET',
      url: '/api/v1/admin/moderation',
      headers: { authorization: `Bearer ${adminJwt}` },
    });
    expect(ok.statusCode).toBe(200);
  });
});
