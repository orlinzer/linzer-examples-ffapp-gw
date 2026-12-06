import {
  CallHandler,
  ExecutionContext,
  Inject,
  Injectable,
  NestInterceptor,
  OnModuleDestroy,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import Redis from 'ioredis';
import { from, of, switchMap, tap, type Observable } from 'rxjs';
import type { AuthenticatedFastifyRequest } from '../auth/auth.guard';

export const GW_IDEMPOTENCY_STORE = Symbol('GW_IDEMPOTENCY_STORE');

export interface IdempotencyStorePort {
  get(key: string): Promise<{ status: number; body: unknown } | null>;
  set(key: string, value: { status: number; body: unknown }, ttlSec: number): Promise<void>;
}

export class RedisIdempotencyStoreAdapter implements IdempotencyStorePort, OnModuleDestroy {
  private readonly redis: Redis | null;
  private readonly mem = new Map<string, { value: { status: number; body: unknown }; expiresAt: number }>();

  constructor(redisUrl: string, nodeEnv: string) {
    this.redis = nodeEnv === 'test' ? null : new Redis(redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
  }

  async get(key: string): Promise<{ status: number; body: unknown } | null> {
    if (this.redis) {
      if (this.redis.status === 'wait') await this.redis.connect();
      const raw = await this.redis.get(key);
      return raw ? (JSON.parse(raw) as { status: number; body: unknown }) : null;
    }
    const cur = this.mem.get(key);
    if (!cur || cur.expiresAt <= Date.now()) {
      this.mem.delete(key);
      return null;
    }
    return cur.value;
  }

  async set(key: string, value: { status: number; body: unknown }, ttlSec: number): Promise<void> {
    if (this.redis) {
      if (this.redis.status === 'wait') await this.redis.connect();
      await this.redis.set(key, JSON.stringify(value), 'EX', ttlSec);
      return;
    }
    this.mem.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      await this.redis.quit().catch(() => this.redis?.disconnect());
    }
  }
}

/**
 * Enforces 24h Idempotency-Key deduplication for workspace/item POST mutations (FR-UX-005).
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(@Inject(GW_IDEMPOTENCY_STORE) private readonly store: IdempotencyStorePort) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<AuthenticatedFastifyRequest>();
    const reply = context.switchToHttp().getResponse<FastifyReply>();
    const rawKey = req.headers['idempotency-key'];

    if (req.method !== 'POST' || typeof rawKey !== 'string' || rawKey.trim().length < 8) {
      return next.handle();
    }

    const scope = req.authUser?.sub ?? req.ip ?? 'anon';
    const cacheKey = `idem:${scope}:${req.url.split('?')[0]}:${rawKey.trim()}`;

    return from(this.store.get(cacheKey)).pipe(
      switchMap((hit) => {
        if (hit) {
          reply.header('x-idempotent-replay', 'true');
          reply.status(hit.status);
          return of(hit.body);
        }
        return next.handle().pipe(
          tap((body) => {
            const status = reply.statusCode >= 200 && reply.statusCode < 300 ? reply.statusCode : 201;
            void this.store.set(cacheKey, { status, body }, 86_400);
          }),
        );
      }),
    );
  }
}
