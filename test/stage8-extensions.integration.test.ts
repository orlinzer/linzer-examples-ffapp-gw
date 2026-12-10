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

describe('Gateway (-gw) Stage 8 Well-Known Universal/App Links & Native Extension Routes', () => {
  let mockBlServer: http.Server;
  let gwApp: NestFastifyApplication;
  const expectedToken = 'test-internal-service-token-123456';
  const wid = '00000000-0000-7000-8000-000000000201';
  const k1 = crypto.generateKeyPairSync('ed25519');
  const jwk: JwksKey = {
    kty: 'OKP',
    crv: 'Ed25519',
    alg: 'EdDSA',
    use: 'sig',
    kid: 'kid-s8',
    x: (k1.publicKey.export({ format: 'jwk' }) as { x?: string }).x ?? '',
  };

  beforeAll(async () => {
    mockBlServer = http.createServer((req, res) => {
      if (req.headers['x-internal-service-token'] !== expectedToken) {
        res.writeHead(401);
        res.end();
        return;
      }
      req.on('data', () => undefined);
      req.on('end', () => {
        if (req.url === '/internal/v1/jwks') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ keys: [jwk] }));
          return;
        }
        if (req.url?.includes('/geo/nearby')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify([
              {
                item_id: '00000000-0000-7000-8000-000000000401',
                title: 'Runbook',
                geo_label: 'San Francisco HQ',
                lat: 37.7749,
                lng: -122.4194,
                distance_meters: 12,
              },
            ]),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ token: 'attr_demo', deep_link_path: '/items/401', claimed: true, claimed_at: null }));
      });
    });

    await new Promise<void>((resolve) => mockBlServer.listen(0, '127.0.0.1', resolve));
    const port = (mockBlServer.address() as { port: number }).port;
    const env = parseGwEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      APP_VERSION: '1.2.0',
      BL_BASE_URL: `http://127.0.0.1:${port}`,
      REDIS_URL: 'redis://127.0.0.1:6379',
      INTERNAL_SERVICE_TOKEN: expectedToken,
      CORS_ALLOWED_ORIGINS: 'https://localhost:8443',
    });

    gwApp = await createGatewayApp(env, {
      redisPing: { ping: async () => ({ status: 'ok', latency_ms: 1 }) },
      rateLimiter: { consume: async () => ({ allowed: true, remaining: 99, retryAfterSec: 60 }) },
    });
    await gwApp.init();
    await gwApp.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await gwApp.close();
    await new Promise<void>((resolve) => mockBlServer.close(() => resolve()));
  });

  it('serves schema-valid Apple App Site Association & Android assetlinks.json with JSON headers (TEC-019)', async () => {
    const aasa = await gwApp.inject({ method: 'GET', url: '/.well-known/apple-app-site-association' });
    expect(aasa.statusCode).toBe(200);
    expect(aasa.headers['content-type']).toContain('application/json');
    expect(aasa.json().applinks.details[0].paths).toContain('/hub/*');
    expect(aasa.json().webcredentials.apps).toContain('TEAMID0001.com.linzerhub.app');

    const dal = await gwApp.inject({ method: 'GET', url: '/.well-known/assetlinks.json' });
    expect(dal.statusCode).toBe(200);
    expect(dal.headers['content-type']).toContain('application/json');
    expect(dal.json()[0].relation).toContain('delegate_permission/common.handle_all_urls');
  });

  it('forwards PostGIS proximity search and deferred attribution claims (FR-UX-013, FR-COMP-008)', async () => {
    const token = signEdJwt(k1.privateKey, 'kid-s8', {
      sub: '00000000-0000-7000-8000-000000000003',
      sid: '00000000-0000-7000-8000-000000000901',
      is_admin: false,
      exp: Math.floor(Date.now() / 1000) + 900,
    });

    const geoRes = await gwApp.inject({
      method: 'GET',
      url: `/api/v1/workspaces/${wid}/geo/nearby?lat=37.7749&lng=-122.4194&radius_km=5`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(geoRes.statusCode).toBe(200);
    expect(geoRes.json()[0].geo_label).toBe('San Francisco HQ');

    const claimRes = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/attribution/claim',
      payload: { token: 'attr_demo', platform: 'ios' },
    });
    expect(claimRes.statusCode).toBe(200);
    expect(claimRes.json().claimed).toBe(true);
  });
});
