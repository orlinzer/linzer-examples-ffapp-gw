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

describe('Gateway (-gw) Stage 3 Idempotency, ETag 412, WS Ticket/WebSocket & Admin RBAC', () => {
  let mockBlServer: http.Server;
  let gwApp: NestFastifyApplication;
  let createCalls = 0;
  const expectedToken = 'test-internal-service-token-123456';
  const k1 = crypto.generateKeyPairSync('ed25519');
  const jwk: JwksKey = {
    kty: 'OKP',
    crv: 'Ed25519',
    alg: 'EdDSA',
    use: 'sig',
    kid: 'kid-s3',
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
        const bodyText = Buffer.concat(chunks).toString('utf8');
        if (req.url === '/internal/v1/jwks') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ keys: [jwk] }));
          return;
        }
        if (req.url === '/internal/v1/workspaces/ws-1/items' && req.method === 'POST') {
          createCalls += 1;
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              id: `item-${createCalls}`,
              tenant_id: 'ws-1',
              title: JSON.parse(bodyText || '{}').title ?? 'Untitled',
              version: 1,
              etag: '"v1"',
            }),
          );
          return;
        }
        if (req.url === '/internal/v1/workspaces/ws-1/items/item-1' && req.method === 'PATCH') {
          if (req.headers['if-match'] === '"v99"') {
            res.writeHead(412, { 'content-type': 'application/problem+json' });
            res.end(JSON.stringify({ error_code: 'PRECONDITION_FAILED', message: 'Stale ETag' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ id: 'item-1', version: 2, etag: '"v2"' }));
          return;
        }
        if (req.url?.startsWith('/internal/v1/workspaces/ws-1/rbac-check')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ allowed: true, role: 'owner', action: 'workspace:read' }));
          return;
        }
        if (req.url === '/internal/v1/admin/users') {
          if (req.headers['x-auth-is-admin'] !== 'true') {
            res.writeHead(403, { 'content-type': 'application/problem+json' });
            res.end(JSON.stringify({ error_code: 'FORBIDDEN', message: 'Admin required' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify([{ id: 'u1', email: 'admin@linzerhub.local', display_name: 'Admin' }]));
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((resolve) => mockBlServer.listen(0, '127.0.0.1', resolve));
    const blPort = (mockBlServer.address() as { port: number }).port;

    const env = parseGwEnv({
      NODE_ENV: 'test',
      PORT: '4003',
      APP_VERSION: '0.3.0',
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
      sub: isAdmin ? '00000000-0000-7000-8000-000000000005' : '00000000-0000-7000-8000-000000000003',
      sid: '00000000-0000-7000-8000-000000000701',
      is_admin: isAdmin,
      is_guest: false,
      iat: now,
      exp: now + 900,
    });
  }

  it('deduplicates POST mutations via Idempotency-Key and forwards ETag 412 checks', async () => {
    const jwt = makeJwt(false);
    const r1 = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/workspaces/ws-1/items',
      headers: { authorization: `Bearer ${jwt}`, 'idempotency-key': 'idem-key-123456' },
      payload: { title: 'Spec One' },
    });
    expect(r1.statusCode).toBe(201);
    expect(r1.headers['etag']).toBe('"v1"');

    const r2 = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/workspaces/ws-1/items',
      headers: { authorization: `Bearer ${jwt}`, 'idempotency-key': 'idem-key-123456' },
      payload: { title: 'Spec One' },
    });
    expect(r2.statusCode).toBe(201);
    expect(r2.headers['x-idempotent-replay']).toBe('true');
    expect(createCalls).toBe(1);

    const stale = await gwApp.inject({
      method: 'PATCH',
      url: '/api/v1/workspaces/ws-1/items/item-1',
      headers: { authorization: `Bearer ${jwt}`, 'if-match': '"v99"' },
      payload: { title: 'Conflict' },
    });
    expect(stale.statusCode).toBe(412);

    const fresh = await gwApp.inject({
      method: 'PATCH',
      url: '/api/v1/workspaces/ws-1/items/item-1',
      headers: { authorization: `Bearer ${jwt}`, 'if-match': '"v1"' },
      payload: { title: 'Updated' },
    });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.headers['etag']).toBe('"v2"');
  });

  it('issues 60s WebSocket tickets and enforces Admin role isolation', async () => {
    const memberJwt = makeJwt(false);
    const ticketRes = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/auth/ws-ticket',
      headers: { authorization: `Bearer ${memberJwt}` },
      payload: {},
    });
    expect(ticketRes.statusCode).toBe(200);
    expect(ticketRes.json().ticket.length).toBeGreaterThanOrEqual(16);

    const deniedAdmin = await gwApp.inject({
      method: 'GET',
      url: '/api/v1/admin/users',
      headers: { authorization: `Bearer ${memberJwt}` },
    });
    expect(deniedAdmin.statusCode).toBe(403);

    const adminJwt = makeJwt(true);
    const okAdmin = await gwApp.inject({
      method: 'GET',
      url: '/api/v1/admin/users',
      headers: { authorization: `Bearer ${adminJwt}` },
    });
    expect(okAdmin.statusCode).toBe(200);
  });
});
