import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { RtcSignalPayloadSchema, type RtcSignalPayload, type WsEventEnvelope } from '@ffapp/contracts';
import type { FastifyInstance } from 'fastify';
import Redis from 'ioredis';
import crypto from 'node:crypto';
import { BlClient } from '../../client/bl.client';
import { JwksVerifierService } from '../auth/jwks-verifier.service';

interface WsClientSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
}

export const GW_REALTIME_CONFIG = Symbol('GW_REALTIME_CONFIG');

@Injectable()
export class RealtimeService implements OnModuleInit, OnModuleDestroy {
  private subRedis: Redis | null = null;
  private pubRedis: Redis | null = null;
  private readonly tickets = new Map<string, { userId: string; isAdmin: boolean; expiresAt: number }>();
  private readonly socketsByWorkspace = new Map<string, Set<{ ws: WsClientSocket; userId: string }>>();
  private readonly sseListeners = new Map<string, Set<(ev: WsEventEnvelope) => void>>();
  private readonly eventRing = new Map<string, WsEventEnvelope[]>();

  constructor(
    @Inject(GW_REALTIME_CONFIG) private readonly config: { redisUrl: string; nodeEnv: string },
    @Inject(JwksVerifierService) private readonly jwks: JwksVerifierService,
    @Inject(BlClient) private readonly blClient: BlClient,
  ) {}

  onModuleInit(): void {
    if (this.config.nodeEnv === 'test') {
      return;
    }
    this.pubRedis = new Redis(this.config.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
    this.subRedis = new Redis(this.config.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
    this.subRedis.on('pmessage', (_pattern, _channel, message) => {
      try {
        const ev = JSON.parse(message) as WsEventEnvelope;
        this.dispatchEvent(ev);
      } catch {
        // Ignore non-JSON Redis pubsub frames.
      }
    });
    void this.subRedis.psubscribe('pubsub:tenant:*').catch(() => undefined);
  }

  async issueWsTicket(userId: string, isAdmin: boolean): Promise<{ ticket: string; expires_in: number }> {
    const ticket = crypto.randomBytes(24).toString('base64url');
    const ttl = 60;
    if (this.pubRedis) {
      if (this.pubRedis.status === 'wait') await this.pubRedis.connect();
      await this.pubRedis.set(`ws:ticket:${ticket}`, JSON.stringify({ userId, isAdmin }), 'EX', ttl);
    } else {
      this.tickets.set(ticket, { userId, isAdmin, expiresAt: Date.now() + ttl * 1000 });
    }
    return { ticket, expires_in: ttl };
  }

  private async consumeWsTicket(ticket: string): Promise<{ userId: string; isAdmin: boolean } | null> {
    if (this.pubRedis) {
      if (this.pubRedis.status === 'wait') await this.pubRedis.connect();
      const raw = await this.pubRedis.get(`ws:ticket:${ticket}`);
      if (!raw) return null;
      await this.pubRedis.del(`ws:ticket:${ticket}`);
      return JSON.parse(raw) as { userId: string; isAdmin: boolean };
    }
    const entry = this.tickets.get(ticket);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.tickets.delete(ticket);
      return null;
    }
    this.tickets.delete(ticket);
    return { userId: entry.userId, isAdmin: entry.isAdmin };
  }

  dispatchEvent(ev: WsEventEnvelope): void {
    const history = this.eventRing.get(ev.tenant_id) ?? [];
    history.push(ev);
    if (history.length > 50) history.shift();
    this.eventRing.set(ev.tenant_id, history);

    const payload = JSON.stringify(ev);
    const conns = this.socketsByWorkspace.get(ev.tenant_id);
    if (conns) {
      for (const entry of conns) {
        if (entry.ws.readyState === 1) {
          entry.ws.send(payload);
        }
      }
    }
    const sse = this.sseListeners.get(ev.tenant_id);
    if (sse) {
      for (const cb of sse) {
        cb(ev);
      }
    }
  }

  subscribeSse(wid: string, listener: (ev: WsEventEnvelope) => void): () => void {
    const set = this.sseListeners.get(wid) ?? new Set();
    set.add(listener);
    this.sseListeners.set(wid, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.sseListeners.delete(wid);
    };
  }

  private relayRtcSignal(
    wid: string,
    senderSocket: WsClientSocket,
    senderUserId: string,
    signal: RtcSignalPayload,
  ): void {
    const ev: WsEventEnvelope = {
      event_id: crypto.randomUUID(),
      type: 'rtc.signal',
      tenant_id: wid,
      timestamp: new Date().toISOString(),
      payload: {
        ...signal,
        sender_user_id: senderUserId,
      },
    };
    const history = this.eventRing.get(wid) ?? [];
    history.push(ev);
    if (history.length > 50) history.shift();
    this.eventRing.set(wid, history);

    const serialized = JSON.stringify(ev);
    const conns = this.socketsByWorkspace.get(wid);
    if (conns) {
      for (const entry of conns) {
        if (entry.ws === senderSocket || entry.ws.readyState !== 1) continue;
        if (signal.target_user_id && entry.userId !== signal.target_user_id) continue;
        entry.ws.send(serialized);
      }
    }
    const sse = this.sseListeners.get(wid);
    if (sse) {
      for (const cb of sse) {
        cb(ev);
      }
    }
  }

  registerWsRoute(fastify: FastifyInstance): void {
    const self = this;
    fastify.get('/ws', { websocket: true }, (rawSocket, req) => {
      const socket = rawSocket as unknown as WsClientSocket;
      let connEntry: { ws: WsClientSocket; userId: string } | null = null;
      let activeWid: string | null = null;

      const broadcastPresence = (wid: string) => {
        const onlineCount = new Set([...(self.socketsByWorkspace.get(wid) ?? [])].map((c) => c.userId)).size;
        self.dispatchEvent({
          event_id: crypto.randomUUID(),
          type: 'presence.changed',
          tenant_id: wid,
          timestamp: new Date().toISOString(),
          payload: { online_count: onlineCount },
        });
      };

      const authPromise = (async (): Promise<boolean> => {
        const query = (req.query as Record<string, string | undefined>) ?? {};
        const wid = query['workspace_id'];
        const ticket = query['ticket'];
        const lastEventId = query['last_event_id'];

        let userId: string | undefined;
        let isAdmin = false;

        if (ticket) {
          const resolved = await self.consumeWsTicket(ticket);
          if (resolved) {
            userId = resolved.userId;
            isAdmin = resolved.isAdmin;
          }
        }
        if (!userId) {
          const authHeader = req.headers.authorization;
          const cookieToken = (req.cookies as Record<string, string | undefined> | undefined)?.['ffapp_access'];
          const jwt =
            typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
              ? authHeader.slice(7).trim()
              : cookieToken;
          if (jwt) {
            const claims = await self.jwks.verifyToken(jwt);
            if (claims) {
              userId = claims.sub;
              isAdmin = claims.is_admin;
            }
          }
        }

        if (!userId) {
          socket.close(4401, 'Unauthorized');
          return false;
        }
        if (!wid) {
          socket.close(4400, 'Missing workspace_id query parameter');
          return false;
        }

        try {
          const rbac = await self.blClient.forwardJson<{ allowed: boolean }>(
            'GET',
            `/internal/v1/workspaces/${encodeURIComponent(wid)}/rbac-check?action=workspace:read`,
            { ctx: { userId, isAdmin } },
          );
          if (!rbac.allowed) {
            socket.close(4403, 'Forbidden');
            return false;
          }
        } catch {
          socket.close(4403, 'Forbidden');
          return false;
        }

        activeWid = wid;
        connEntry = { ws: socket, userId };
        const bucket = self.socketsByWorkspace.get(wid) ?? new Set();
        bucket.add(connEntry);
        self.socketsByWorkspace.set(wid, bucket);

        if (lastEventId) {
          const ring = self.eventRing.get(wid) ?? [];
          const idx = ring.findIndex((e) => e.event_id === lastEventId);
          const replay = idx >= 0 ? ring.slice(idx + 1) : ring;
          for (const ev of replay) {
            if (socket.readyState === 1) socket.send(JSON.stringify(ev));
          }
        }

        broadcastPresence(wid);
        return true;
      })();

      // Attach message and close listeners synchronously so early frames during async auth are handled cleanly
      socket.on('message', (raw: unknown) => {
        void authPromise.then((authed) => {
          if (!authed) return;
          const text = String(raw ?? '');
          if (text === 'ping' && socket.readyState === 1) {
            socket.send('pong');
            return;
          }
          if (text.startsWith('{') && activeWid && connEntry) {
            try {
              const msg = JSON.parse(text) as { type?: unknown; payload?: unknown };
              if (msg.type === 'rtc.signal') {
                const parsed = RtcSignalPayloadSchema.safeParse(msg.payload);
                if (parsed.success) {
                  self.relayRtcSignal(activeWid, socket, connEntry.userId, parsed.data);
                }
              }
            } catch {
              // Ignore malformed JSON frames
            }
          }
        });
      });

      socket.on('close', () => {
        if (activeWid && connEntry) {
          const set = self.socketsByWorkspace.get(activeWid);
          if (set) {
            set.delete(connEntry);
            if (set.size === 0) self.socketsByWorkspace.delete(activeWid);
          }
          broadcastPresence(activeWid);
        }
      });
    });
  }

  async onModuleDestroy(): Promise<void> {
    for (const set of this.socketsByWorkspace.values()) {
      for (const entry of set) {
        entry.ws.close(1001, 'Server shutting down');
      }
    }
    this.socketsByWorkspace.clear();
    await this.subRedis?.quit().catch(() => this.subRedis?.disconnect());
    await this.pubRedis?.quit().catch(() => this.pubRedis?.disconnect());
  }
}
