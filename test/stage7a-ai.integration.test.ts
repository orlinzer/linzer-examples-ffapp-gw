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

describe('Gateway (-gw) Stage 7A AI SSE Streaming, Quota 402 & HITL Approvals', () => {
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
    kid: 'kid-s7a',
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
        if (req.url === `/internal/v1/workspaces/${wid}/ai/chat` && req.method === 'POST') {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { message?: string };
          if (parsed.message === 'OVER_QUOTA') {
            res.writeHead(402, { 'content-type': 'application/problem+json' });
            res.end(
              JSON.stringify({
                type: 'https://linzerhub.local/errors/quota_exceeded',
                title: 'PAYMENT REQUIRED',
                status: 402,
                detail: 'AI token quota exceeded.',
                error_code: 'QUOTA_EXCEEDED',
                trace_id: 'bl-ai-quota',
              }),
            );
            return;
          }
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(
            'event: provenance\ndata: {"ai_generated":true,"provider_mode":"local_sandbox","model":"qwen2.5:1.5b","zero_retention":true,"no_training":true}\n\n',
          );
          res.write('event: token\ndata: {"text":"Postgres RLS enabled [1]."}\n\n');
          res.write('event: citations\ndata: {"citations":[{"index":1,"item_id":"00000000-0000-7000-8000-000000000401","title":"Runbook","excerpt":"RLS","score":0.9}]}\n\n');
          res.end('event: done\ndata: {"thread_id":"t-1","message_id":"m-1"}\n\n');
          return;
        }
        if (req.url?.includes('/approvals/')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ id: 'a1', status: 'executed' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ deleted: true }));
      });
    });

    await new Promise<void>((resolve) => mockBlServer.listen(0, '127.0.0.1', resolve));
    const port = (mockBlServer.address() as { port: number }).port;
    const env = parseGwEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      APP_VERSION: '1.1.0-rc.1',
      BL_BASE_URL: `http://127.0.0.1:${port}`,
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

  it('streams SSE provenance, tokens, citations and done over POST /ai/chat (FR-AI-001/004/005)', async () => {
    const token = signEdJwt(k1.privateKey, 'kid-s7a', {
      sub: '00000000-0000-7000-8000-000000000003',
      sid: '00000000-0000-7000-8000-000000000901',
      is_admin: false,
      exp: Math.floor(Date.now() / 1000) + 600,
    });

    const sseRes = await gwApp.inject({
      method: 'POST',
      url: `/api/v1/workspaces/${wid}/ai/chat`,
      headers: { authorization: `Bearer ${token}` },
      payload: { message: 'Summarize architecture' },
    });
    expect(sseRes.statusCode).toBe(200);
    expect(sseRes.headers['content-type']).toContain('text/event-stream');
    expect(sseRes.body).toContain('event: provenance');
    expect(sseRes.body).toContain('Postgres RLS enabled [1]');
    expect(sseRes.body).toContain('event: citations');
    expect(sseRes.body).toContain('event: done');
  });

  it('preserves 402 QUOTA_EXCEEDED and forwards HITL approvals + thread deletes (FR-AI-002/003/006)', async () => {
    const token = signEdJwt(k1.privateKey, 'kid-s7a', {
      sub: '00000000-0000-7000-8000-000000000003',
      sid: '00000000-0000-7000-8000-000000000901',
      is_admin: false,
      exp: Math.floor(Date.now() / 1000) + 600,
    });

    const quotaRes = await gwApp.inject({
      method: 'POST',
      url: `/api/v1/workspaces/${wid}/ai/chat`,
      headers: { authorization: `Bearer ${token}` },
      payload: { message: 'OVER_QUOTA' },
    });
    expect(quotaRes.statusCode).toBe(402);
    expect(quotaRes.json().error_code).toBe('QUOTA_EXCEEDED');

    const apprRes = await gwApp.inject({
      method: 'POST',
      url: `/api/v1/workspaces/${wid}/ai/approvals/a1`,
      headers: { authorization: `Bearer ${token}` },
      payload: { decision: 'approve' },
    });
    expect(apprRes.statusCode).toBe(201);
    expect(apprRes.json().status).toBe('executed');

    const delRes = await gwApp.inject({
      method: 'DELETE',
      url: `/api/v1/workspaces/${wid}/ai/threads/t1`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().deleted).toBe(true);
  });
});
