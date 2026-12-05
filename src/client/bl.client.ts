import { HttpException, Inject, Injectable, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import {
  PublicConfigResponseSchema,
  ReadinessResponseSchema,
  SystemMetaResponseSchema,
  type PublicConfigResponse,
  type ReadinessResponse,
  type SystemMetaResponse,
} from '@ffapp/contracts';
import { Pool } from 'undici';
import type { z } from 'zod';

export const BL_CLIENT_CONFIG = Symbol('BL_CLIENT_CONFIG');

export interface BlClientConfig {
  baseUrl: string;
  internalToken: string;
}

@Injectable()
export class BlClient implements OnModuleDestroy {
  private readonly pool: Pool;
  private readonly basePath: string;
  private readonly token: string;

  constructor(@Inject(BL_CLIENT_CONFIG) config: BlClientConfig) {
    const parsed = new URL(config.baseUrl);
    this.pool = new Pool(parsed.origin, {
      connections: 32,
      keepAliveTimeout: 30000,
    });
    this.basePath = parsed.pathname.replace(/\/$/, '');
    this.token = config.internalToken;
  }

  async getReadyz(traceCtx?: { requestId?: string; traceparent?: string }): Promise<ReadinessResponse> {
    return this.requestJson('/internal/v1/readyz', ReadinessResponseSchema, traceCtx, true);
  }

  async getMeta(traceCtx?: { requestId?: string; traceparent?: string }): Promise<SystemMetaResponse> {
    return this.requestJson('/internal/v1/meta', SystemMetaResponseSchema, traceCtx);
  }

  async getConfig(traceCtx?: { requestId?: string; traceparent?: string }): Promise<PublicConfigResponse> {
    return this.requestJson('/internal/v1/config', PublicConfigResponseSchema, traceCtx);
  }

  private async requestJson<T>(
    path: string,
    schema: z.ZodType<T>,
    traceCtx?: { requestId?: string; traceparent?: string },
    allow503 = false,
  ): Promise<T> {
    try {
      const headers: Record<string, string> = {
        accept: 'application/json',
        'x-internal-service-token': this.token,
        'x-request-id': traceCtx?.requestId ?? 'gw-internal',
      };
      if (traceCtx?.traceparent) {
        headers['traceparent'] = traceCtx.traceparent;
      }

      const res = await this.pool.request({
        path: `${this.basePath}${path}`,
        method: 'GET',
        headers,
        headersTimeout: 5000,
        bodyTimeout: 15000,
      });

      const text = await res.body.text();
      const parsedBody = text ? (JSON.parse(text) as unknown) : null;

      if (res.statusCode >= 400 && !(allow503 && res.statusCode === 503)) {
        throw new HttpException(
          typeof parsedBody === 'object' && parsedBody !== null
            ? (parsedBody as Record<string, unknown>)
            : { message: `Business logic returned HTTP ${res.statusCode}` },
          res.statusCode,
        );
      }

      return schema.parse(parsedBody);
    } catch (err) {
      if (err instanceof HttpException) {
        throw err;
      }
      throw new ServiceUnavailableException(
        err instanceof Error ? `Business logic unreachable: ${err.message}` : 'Business logic unreachable',
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.close();
  }
}
