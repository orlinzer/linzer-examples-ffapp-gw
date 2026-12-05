import crypto from 'node:crypto';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProblemDetailsSchema, type JwksKey } from '@ffapp/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { parseGwEnv } from '../src/config/env.schema';
import { createGatewayApp } from '../src/main';

function signEdJwt(
  privateKey: crypto.KeyObject,
  kid: string,
  payload: Record<string, unknown>,
): string {
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid })).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const input = `${headerB64}.${payloadB64}`;
  const sig = crypto.sign(null, Buffer.from(input, 'utf8'), privateKey).toString('base64url');
  return `${input}.${sig}`;
}

describe('Gateway (-gw) Stage 2 Edge Auth, CSRF, JWKS Rotation & Rate Limit Integration', () => {
  let mockBlServer: http.Server;
  let mockBlPort = 0;
  let gwApp: NestFastifyApplication;
  const expectedToken = 'test-internal-service-token-123456';

  const k1 = crypto.generateKeyPairSync('ed25519');
  const k2 = crypto.generateKeyPairSync('ed25519');
  const kid1 = 'kid-v1';
  const kid2 = 'kid-v2';

  const makeJwk = (pub: crypto.KeyObject, kid: string): JwksKey => {
    const raw = pub.export({ format: 'jwk' }) as { x?: string };
    return {
      kty: 'OKP',
      crv: 'Ed25519',
      alg: 'EdDSA',
      use: 'sig',
      kid,
      x: raw.x ?? '',
    };
  };

  let activeKeys: JwksKey[] = [makeJwk(k1.publicKey, kid1)];
  let forceRateLimit = false;

  beforeAll(async () => {
    mockBlServer = http.createServer((req, res) => {
      if (req.headers['x-internal-service-token'] !== expectedToken) {
        res.writeHead(401, { 'content-type': 'application/problem+json' });
        res.end(JSON.stringify({ detail: 'Invalid internal token' }));
        return;
      }

      if (req.url === '/internal/v1/jwks') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ keys: activeKeys }));
        return;
      }

      if (req.url === '/internal/v1/me') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: req.headers['x-auth-user-id'],
            session_id: req.headers['x-auth-session-id'],
            email: 'pro@linzerhub.local',
          }),
        );
        return;
      }

      if (req.url?.startsWith('/internal/v1/workspaces/') && req.url.includes('rbac-check?action=workspace%3Amanage')) {
        res.writeHead(403, { 'content-type': 'application/problem+json' });
        res.end(
          JSON.stringify({
            type: 'https://linzerhub.local/errors/forbidden',
            title: 'Forbidden',
            status: 403,
            detail: "Action 'workspace:manage' requires workspace role 'owner' or higher.",
            error_code: 'FORBIDDEN',
            trace_id: String(req.headers['x-request-id'] || 'bl-trace'),
          }),
        );
        return;
      }

      if (req.url === '/internal/v1/auth/logout') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ logged_out: true }));
        return;
      }

      res.writeHead(404, { 'content-type': 'application/problem+json' });
      res.end(JSON.stringify({ detail: 'Not found' }));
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
      APP_VERSION: '0.2.0',
      BL_BASE_URL: `http://127.0.0.1:${mockBlPort}`,
      INTERNAL_SERVICE_TOKEN: expectedToken,
      REDIS_URL: 'redis://127.0.0.1:6379',
      CORS_ALLOWED_ORIGINS: 'https://localhost:8443,http://127.0.0.1:3000',
      LOG_LEVEL: 'error',
    });

    gwApp = await createGatewayApp(env, {
      redisPing: { ping: async () => ({ status: 'ok', latency_ms: 1 }) },
      rateLimiter: {
        consume: async (_key, max) => ({
          allowed: !forceRateLimit,
          remaining: forceRateLimit ? 0 : max - 1,
          retryAfterSec: 42,
        }),
      },
    });
    await gwApp.init();
    await gwApp.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await gwApp?.close();
    await new Promise<void>((resolve) => mockBlServer.close(() => resolve()));
  });

  it('rejects unauthenticated requests with RFC 9457 401 and verifies Ed25519 JWT + zero-downtime JWKS rotation', async () => {
    const unauth = await gwApp.inject({ method: 'GET', url: '/api/v1/me' });
    expect(unauth.statusCode).toBe(401);
    expect(ProblemDetailsSchema.parse(unauth.json()).error_code).toBe('UNAUTHORIZED');

    const now = Math.floor(Date.now() / 1000);
    const jwt1 = signEdJwt(k1.privateKey, kid1, {
      sub: '00000000-0000-7000-8000-000000000003',
      sid: '00000000-0000-7000-8000-000000000099',
      is_admin: false,
      is_guest: false,
      jti: 'jti-1',
      iat: now,
      exp: now + 900,
    });

    const ok1 = await gwApp.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${jwt1}` },
    });
    expect(ok1.statusCode).toBe(200);
    expect(ok1.json().id).toBe('00000000-0000-7000-8000-000000000003');

    // Simulate zero-downtime key rotation in -bl: add k2 while keeping k1
    activeKeys = [makeJwk(k2.publicKey, kid2), makeJwk(k1.publicKey, kid1)];
    const jwt2 = signEdJwt(k2.privateKey, kid2, {
      sub: '00000000-0000-7000-8000-000000000005',
      sid: '00000000-0000-7000-8000-000000000100',
      is_admin: true,
      is_guest: false,
      jti: 'jti-2',
      iat: now,
      exp: now + 900,
    });

    const ok2 = await gwApp.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${jwt2}` },
    });
    expect(ok2.statusCode).toBe(200);
    expect(ok2.json().id).toBe('00000000-0000-7000-8000-000000000005');

    const jwksRes = await gwApp.inject({ method: 'GET', url: '/.well-known/jwks.json' });
    expect(jwksRes.statusCode).toBe(200);
    expect(jwksRes.json().keys).toHaveLength(2);
  });

  it('enforces strict Origin/CSRF checks (403), RBAC denials (403), and rate-limit 429 + Retry-After', async () => {
    const badOrigin = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { origin: 'https://evil.example.com' },
    });
    expect(badOrigin.statusCode).toBe(403);
    expect(ProblemDetailsSchema.parse(badOrigin.json()).error_code).toBe('FORBIDDEN');

    const badCsrf = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: {
        origin: 'https://localhost:8443',
        cookie: 'ffapp_access=abc; ffapp_csrf=expected-csrf',
        'x-csrf-token': 'wrong-csrf',
      },
    });
    expect(badCsrf.statusCode).toBe(403);

    const now = Math.floor(Date.now() / 1000);
    const jwt1 = signEdJwt(k1.privateKey, kid1, {
      sub: '00000000-0000-7000-8000-000000000001',
      sid: '00000000-0000-7000-8000-000000000098',
      is_admin: false,
      is_guest: false,
      jti: 'jti-3',
      iat: now,
      exp: now + 900,
    });

    const rbacDenied = await gwApp.inject({
      method: 'GET',
      url: '/api/v1/workspaces/00000000-0000-7000-8000-000000000201/rbac-check?action=workspace:manage',
      headers: { authorization: `Bearer ${jwt1}` },
    });
    expect(rbacDenied.statusCode).toBe(403);
    expect(ProblemDetailsSchema.parse(rbacDenied.json()).error_code).toBe('FORBIDDEN');

    forceRateLimit = true;
    const throttled = await gwApp.inject({ method: 'GET', url: '/healthz' });
    forceRateLimit = false;
    expect(throttled.statusCode).toBe(429);
    expect(throttled.headers['retry-after']).toBe('42');
    expect(ProblemDetailsSchema.parse(throttled.json()).error_code).toBe('RATE_LIMITED');
  });

  it('publishes Stage 2 auth and account paths in /api/v1/openapi.json', async () => {
    const oas = await gwApp.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(oas.statusCode).toBe(200);
    const paths = Object.keys(oas.json().paths || {});
    expect(paths).toContain('/api/v1/auth/register');
    expect(paths).toContain('/api/v1/auth/login');
    expect(paths).toContain('/api/v1/auth/refresh');
    expect(paths).toContain('/api/v1/me/export');
    expect(paths).toContain('/api/v1/workspaces/{wid}/rbac-check');
  });
});
