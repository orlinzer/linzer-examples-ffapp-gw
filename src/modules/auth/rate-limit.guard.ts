import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  OnModuleDestroy,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import Redis from 'ioredis';

export const GW_RATE_LIMITER = Symbol('GW_RATE_LIMITER');
export const RATE_LIMIT_META = 'gw:rate_limit';

export interface RateLimitPolicy {
  max: number;
  windowSec: number;
}

export const RateLimit = (policy: RateLimitPolicy) => SetMetadata(RATE_LIMIT_META, policy);

export interface RateLimiterPort {
  consume(key: string, max: number, windowSec: number): Promise<{ allowed: boolean; remaining: number; retryAfterSec: number }>;
}

export class RedisRateLimiterAdapter implements RateLimiterPort, OnModuleDestroy {
  private readonly redis: Redis | null;
  private readonly mem = new Map<string, { count: number; resetAt: number }>();

  constructor(redisUrl: string, nodeEnv: string) {
    this.redis =
      nodeEnv === 'test'
        ? null
        : new Redis(redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
  }

  async consume(
    key: string,
    max: number,
    windowSec: number,
  ): Promise<{ allowed: boolean; remaining: number; retryAfterSec: number }> {
    if (this.redis) {
      if (this.redis.status === 'wait') {
        await this.redis.connect();
      }
      const count = await this.redis.incr(key);
      if (count === 1) {
        await this.redis.expire(key, windowSec);
      }
      const ttl = Math.max(1, await this.redis.ttl(key));
      return {
        allowed: count <= max,
        remaining: Math.max(0, max - count),
        retryAfterSec: ttl,
      };
    }

    const now = Date.now();
    const cur = this.mem.get(key);
    if (!cur || cur.resetAt <= now) {
      this.mem.set(key, { count: 1, resetAt: now + windowSec * 1000 });
      return { allowed: true, remaining: Math.max(0, max - 1), retryAfterSec: windowSec };
    }
    cur.count += 1;
    const retryAfterSec = Math.max(1, Math.ceil((cur.resetAt - now) / 1000));
    return {
      allowed: cur.count <= max,
      remaining: Math.max(0, max - cur.count),
      retryAfterSec,
    };
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      await this.redis.quit().catch(() => this.redis?.disconnect());
    }
  }
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(GW_RATE_LIMITER) private readonly limiter: RateLimiterPort,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const policy =
      this.reflector.getAllAndOverride<RateLimitPolicy | undefined>(RATE_LIMIT_META, [
        context.getHandler(),
        context.getClass(),
      ]) ?? { max: 120, windowSec: 60 };

    const req = context.switchToHttp().getRequest<FastifyRequest & { authUser?: { sub: string } }>();
    const reply = context.switchToHttp().getResponse<FastifyReply>();
    const route = req.url.split('?')[0] ?? '/';
    const ip = req.ip || '127.0.0.1';
    const key = req.authUser ? `rl:usr:${req.authUser.sub}:${route}` : `rl:ip:${ip}:${route}`;

    const res = await this.limiter.consume(key, policy.max, policy.windowSec);
    void reply.header('x-ratelimit-limit', String(policy.max));
    void reply.header('x-ratelimit-remaining', String(res.remaining));

    if (!res.allowed) {
      throw new HttpException(
        { message: 'Rate limit exceeded. Try again later.', retry_after: res.retryAfterSec },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
