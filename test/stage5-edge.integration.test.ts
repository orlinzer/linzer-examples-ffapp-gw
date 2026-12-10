import crypto from 'node:crypto';
import http from 'node:http';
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

describe('Gateway (-gw) Stage 5 Billing, Quotas, Webhooks, Ads SSV & ads.txt', () => {
  let mockBlServer: http.Server;
  let gwApp: NestFastifyApplication;
  const expectedToken = 'test-internal-service-token-123456';
  const k1 = crypto.generateKeyPairSync('ed25519');
  const jwk: JwksKey = {
    kty: 'OKP',
    crv: 'Ed25519',
    alg: 'EdDSA',
    use: 'sig',
    kid: 'kid-s5',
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
        if (req.url === '/internal/v1/jwks') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ keys: [jwk] }));
          return;
        }
        if (req.url?.startsWith('/internal/v1/billing/catalog')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ currency: 'USD', country_code: 'US', vat_rate_pct: 0, plans: [] }));
          return;
        }
        if (req.url === '/internal/v1/webhooks/billing/stripe' && req.method === 'POST') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ processed: true, deduplicated: false, sig: req.headers['x-billing-signature'] ?? null }));
          return;
        }
        if (req.url === '/internal/v1/ads/ssv' && req.method === 'POST') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ verified: true, credited: true, deduplicated: false, transaction_id: 'tx-1' }));
          return;
        }
        if (req.url?.includes('/items') && req.method === 'POST') {
          res.writeHead(402, { 'content-type': 'application/problem+json' });
          res.end(
            JSON.stringify({
              type: 'https://linzerhub.local/errors/quota_exceeded',
              title: 'PAYMENT REQUIRED',
              status: 402,
              detail: 'Workspace quota exceeded for items.',
              error_code: 'QUOTA_EXCEEDED',
              trace_id: 'bl-trace-quota',
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise<void>((resolve) => mockBlServer.listen(0, '127.0.0.1', resolve));
    const addr = mockBlServer.address() as { port: number };
    const env = parseGwEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      APP_VERSION: '0.5.0',
      BL_BASE_URL: `http://127.0.0.1:${addr.port}`,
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

  it('serves /ads.txt and /app-ads.txt as plain text (TEC-019)', async () => {
    const adsRes = await gwApp.inject({ method: 'GET', url: '/ads.txt' });
    expect(adsRes.statusCode).toBe(200);
    expect(adsRes.headers['content-type']).toContain('text/plain');
    expect(adsRes.body).toContain('google.com, pub-0000000000000000');

    const appAdsRes = await gwApp.inject({ method: 'GET', url: '/app-ads.txt' });
    expect(appAdsRes.statusCode).toBe(200);
    expect(appAdsRes.body).toContain('DIRECT');
  });

  it('exempts /api/v1/webhooks/stripe and /api/v1/ads/ssv from CSRF while forwarding signature header', async () => {
    const whRes = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/webhooks/stripe',
      headers: {
        cookie: 'ffapp_access=fake; ffapp_csrf=abc',
        'x-billing-signature': 't=1700000000,v1=' + 'a'.repeat(64),
      },
      payload: { event_id: 'evt-1', event_type: 'renewal_failed', tenant_id: '00000000-0000-7000-8000-000000000202' },
    });
    expect(whRes.statusCode).toBe(200);
    expect(whRes.json().sig).toContain('v1=');

    const ssvRes = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/ads/ssv',
      headers: { cookie: 'ffapp_access=fake; ffapp_csrf=abc' },
      payload: { transaction_id: 'tx-1', user_id: '00000000-0000-7000-8000-000000000001', timestamp: 1700000000, signature: 'b'.repeat(64) },
    });
    expect(ssvRes.statusCode).toBe(200);
    expect(ssvRes.json().credited).toBe(true);
  });

  it('preserves 402 QUOTA_EXCEEDED RFC 9457 envelope and exposes dynamic billing catalog', async () => {
    const catRes = await gwApp.inject({ method: 'GET', url: '/api/v1/billing/catalog?currency=USD&country=US' });
    expect(catRes.statusCode).toBe(200);
    expect(catRes.json().currency).toBe('USD');

    const token = signEdJwt(k1.privateKey, 'kid-s5', {
      sub: '00000000-0000-7000-8000-000000000001',
      sid: '00000000-0000-7000-8000-000000000901',
      is_admin: false,
      exp: Math.floor(Date.now() / 1000) + 600,
    });

    const quotaRes = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/workspaces/00000000-0000-7000-8000-000000000202/items',
      headers: { authorization: `Bearer ${token}` },
      payload: { title: 'Blocked Item' },
    });
    expect(quotaRes.statusCode).toBe(402);
    expect(quotaRes.json().error_code).toBe('QUOTA_EXCEEDED');
  });
});
