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

describe('Gateway (-gw) Stage 7B WebRTC Rooms, Consent Conflict & Authenticated WS Signal Relay', () => {
  let mockBlServer: http.Server;
  let gwApp: NestFastifyApplication;
  const expectedToken = 'test-internal-service-token-123456';
  const wid = '00000000-0000-7000-8000-000000000201';
  const rid = '00000000-0000-7000-8000-000000000951';
  const k1 = crypto.generateKeyPairSync('ed25519');
  const jwk: JwksKey = {
    kty: 'OKP',
    crv: 'Ed25519',
    alg: 'EdDSA',
    use: 'sig',
    kid: 'kid-s7b',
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
        if (req.url?.includes('/rbac-check')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ allowed: true, role: 'owner' }));
          return;
        }
        if (req.url === `/internal/v1/workspaces/${wid}/rtc/rooms/${rid}/recording` && req.method === 'POST') {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { active?: boolean };
          if (parsed.active) {
            res.writeHead(409, { 'content-type': 'application/problem+json' });
            res.end(
              JSON.stringify({
                type: 'https://linzerhub.local/errors/conflict',
                title: 'CONFLICT',
                status: 409,
                detail: 'CONSENT_REQUIRED: All active participants must grant recording consent first.',
                error_code: 'CONFLICT',
                trace_id: 'bl-rtc-rec',
              }),
            );
            return;
          }
        }
        if (req.url === `/internal/v1/workspaces/${wid}/rtc/rooms/${rid}/token` && req.method === 'POST') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              room: {
                id: rid,
                tenant_id: wid,
                host_user_id: '00000000-0000-7000-8000-000000000003',
                title: 'Sync Room',
                livekit_room_name: 'tenant-201-room-951',
                recording_active: false,
                transcription_active: false,
                participant_count: 1,
                started_at: new Date().toISOString(),
                ended_at: null,
              },
              livekit_url: 'ws://127.0.0.1:7880',
              livekit_token: 'hdr.pay.sig',
              ice_servers: [{ urls: ['stun:127.0.0.1:3478'] }],
              turn_expires_at: new Date().toISOString(),
              recording_banner_required: false,
              recording_notice: null,
              simulcast_layers: ['high', 'medium', 'low', 'audio_only'],
              consents: [],
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([]));
      });
    });

    await new Promise<void>((resolve) => mockBlServer.listen(0, '127.0.0.1', resolve));
    const port = (mockBlServer.address() as { port: number }).port;
    const env = parseGwEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      APP_VERSION: '1.1.0',
      BL_BASE_URL: `http://127.0.0.1:${port}`,
      REDIS_URL: 'redis://127.0.0.1:6379',
      INTERNAL_SERVICE_TOKEN: expectedToken,
      CORS_ALLOWED_ORIGINS: 'https://localhost:8443',
      RATE_LIMIT_MAX: '200',
      RATE_LIMIT_WINDOW_SEC: '60',
    });

    gwApp = await createGatewayApp(env, {
      redisPing: { ping: async () => ({ status: 'ok', latency_ms: 1 }) },
      rateLimiter: { consume: async () => ({ allowed: true, remaining: 99, retryAfterSec: 60 }) },
    });
    await gwApp.init();
    await gwApp.getHttpAdapter().getInstance().ready();
    await gwApp.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await gwApp.close();
    await new Promise<void>((resolve) => mockBlServer.close(() => resolve()));
  });

  it('proxies RTC join tokens and forwards 409 CONSENT_REQUIRED RFC 9457 error cleanly', async () => {
    const token = signEdJwt(k1.privateKey, 'kid-s7b', {
      sub: '00000000-0000-7000-8000-000000000003',
      sid: '00000000-0000-7000-8000-000000000901',
      is_admin: false,
      exp: Math.floor(Date.now() / 1000) + 900,
    });

    const joinRes = await gwApp.inject({
      method: 'POST',
      url: `/api/v1/workspaces/${wid}/rtc/rooms/${rid}/token`,
      headers: { authorization: `Bearer ${token}` },
      payload: { audio_only: false },
    });
    expect(joinRes.statusCode).toBe(200);
    expect(joinRes.json().livekit_url).toBe('ws://127.0.0.1:7880');

    const conflictRes = await gwApp.inject({
      method: 'POST',
      url: `/api/v1/workspaces/${wid}/rtc/rooms/${rid}/recording`,
      headers: { authorization: `Bearer ${token}` },
      payload: { active: true, consent_type: 'recording' },
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.json().detail).toContain('CONSENT_REQUIRED');
  });

  it('relays authenticated WebSocket rtc.signal frames across workspace peers with server-stamped sender_user_id', async () => {
    const peerAId = '00000000-0000-7000-8000-000000000003';
    const peerBId = '00000000-0000-7000-8000-000000000005';
    const tokA = signEdJwt(k1.privateKey, 'kid-s7b', {
      sub: peerAId,
      sid: '00000000-0000-7000-8000-000000000901',
      is_admin: false,
      exp: Math.floor(Date.now() / 1000) + 900,
    });
    const tokB = signEdJwt(k1.privateKey, 'kid-s7b', {
      sub: peerBId,
      sid: '00000000-0000-7000-8000-000000000902',
      is_admin: true,
      exp: Math.floor(Date.now() / 1000) + 900,
    });

    const tARes = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/auth/ws-ticket',
      headers: { authorization: `Bearer ${tokA}` },
    });
    const tBRes = await gwApp.inject({
      method: 'POST',
      url: '/api/v1/auth/ws-ticket',
      headers: { authorization: `Bearer ${tokB}` },
    });
    const ticketA = (tARes.json() as { ticket: string }).ticket;
    const ticketB = (tBRes.json() as { ticket: string }).ticket;

    const addr = gwApp.getHttpServer().address() as { port: number };
    const wsA = new globalThis.WebSocket(`ws://127.0.0.1:${addr.port}/ws?workspace_id=${wid}&ticket=${ticketA}`);
    const wsB = new globalThis.WebSocket(`ws://127.0.0.1:${addr.port}/ws?workspace_id=${wid}&ticket=${ticketB}`);

    const relayed = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for rtc.signal relay')), 5000);
      let openCount = 0;
      const sendWhenReady = () => {
        openCount += 1;
        if (openCount === 2) {
          setTimeout(() => {
            wsA.send(
              JSON.stringify({
                type: 'rtc.signal',
                payload: {
                  room_id: rid,
                  signal_type: 'ice_restart',
                  target_user_id: peerBId,
                  data: { attempt: 1 },
                },
              }),
            );
          }, 80);
        }
      };

      wsA.addEventListener('open', sendWhenReady);
      wsB.addEventListener('open', sendWhenReady);
      wsB.addEventListener('message', (event) => {
        const text = String(event.data);
        if (!text.startsWith('{')) return;
        const ev = JSON.parse(text) as { type?: string; payload?: Record<string, unknown> };
        if (ev.type === 'rtc.signal' && ev.payload?.signal_type === 'ice_restart') {
          clearTimeout(timer);
          resolve(ev.payload);
        }
      });
    });

    expect(relayed.sender_user_id).toBe(peerAId);
    expect(relayed.room_id).toBe(rid);
    wsA.close();
    wsB.close();
  });
});
