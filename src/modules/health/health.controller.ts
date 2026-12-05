import { Controller, Get, Inject, OnModuleDestroy, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { DependencyCheck, HealthResponse, ReadinessResponse } from '@ffapp/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import Redis from 'ioredis';
import { BlClient } from '../../client/bl.client';

export const GW_REDIS_PING = Symbol('GW_REDIS_PING');
export const GW_META_INFO = Symbol('GW_META_INFO');

export interface RedisHealthPort {
  ping(): Promise<DependencyCheck>;
}

export class IoredisHealthAdapter implements RedisHealthPort, OnModuleDestroy {
  private readonly redis: Redis;

  constructor(redisUrl: string) {
    this.redis = new Redis(redisUrl, {
      maxRetriesPerRequest: 2,
      lazyConnect: true,
    });
  }

  async ping(): Promise<DependencyCheck> {
    const start = Date.now();
    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect();
      }
      const res = await this.redis.ping();
      return { status: res === 'PONG' ? 'ok' : 'degraded', latency_ms: Date.now() - start };
    } catch (error) {
      return {
        status: 'down',
        latency_ms: Date.now() - start,
        detail: error instanceof Error ? error.message : 'Redis check failed',
      };
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit().catch(() => this.redis.disconnect());
  }
}

@ApiTags('Health')
@Controller()
export class HealthController {
  constructor(
    @Inject(GW_REDIS_PING) private readonly redisPing: RedisHealthPort,
    @Inject(GW_META_INFO) private readonly metaInfo: { version: string },
    @Inject(BlClient) private readonly blClient: BlClient,
  ) {}

  @Get('healthz')
  @ApiOperation({ summary: 'Gateway process liveness probe' })
  @ApiResponse({ status: 200, description: 'Gateway process is alive' })
  healthz(): HealthResponse {
    return {
      status: 'ok',
      service: 'linzer-examples-ffapp-gw',
      version: this.metaInfo.version,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('readyz')
  @ApiOperation({ summary: 'Gateway readiness probe (checks Redis + Business Logic dependencies)' })
  @ApiResponse({ status: 200, description: 'All downstream dependencies operational' })
  @ApiResponse({ status: 503, description: 'One or more dependencies unreachable or down' })
  async readyz(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ReadinessResponse> {
    const traceCtx = {
      requestId: typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : undefined,
      traceparent: typeof req.headers['traceparent'] === 'string' ? req.headers['traceparent'] : undefined,
    };

    const redisCheck = await this.redisPing.ping();
    let checks: Record<string, DependencyCheck> = { redis: redisCheck };

    try {
      const blReady = await this.blClient.getReadyz(traceCtx);
      checks = {
        ...checks,
        business_logic: { status: blReady.status },
        ...blReady.checks,
      };
    } catch (err) {
      checks.business_logic = {
        status: 'down',
        detail: err instanceof Error ? err.message : 'Business logic unreachable',
      };
    }

    const statuses = Object.values(checks).map((c) => c.status);
    const overall = statuses.some((s) => s === 'down')
      ? 'down'
      : statuses.some((s) => s === 'degraded')
        ? 'degraded'
        : 'ok';

    if (overall === 'down') {
      reply.status(503);
    }

    return {
      status: overall,
      service: 'linzer-examples-ffapp-gw',
      version: this.metaInfo.version,
      timestamp: new Date().toISOString(),
      checks,
    };
  }
}
