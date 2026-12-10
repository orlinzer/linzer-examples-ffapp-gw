import { HttpException, Inject, Injectable, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import {
  JwksResponseSchema,
  PublicConfigResponseSchema,
  ReadinessResponseSchema,
  SystemMetaResponseSchema,
  type JwksResponse,
  type PublicConfigResponse,
  type ReadinessResponse,
  type SystemMetaResponse,
} from '@ffapp/contracts';
import { Pool } from 'undici';
import type { z } from 'zod';
import { GwCircuitBreaker, type CircuitState } from '../common/circuit-breaker';

export const BL_CLIENT_CONFIG = Symbol('BL_CLIENT_CONFIG');

export interface BlClientConfig {
  baseUrl: string;
  internalToken: string;
  circuitBreaker?: GwCircuitBreaker;
}

export interface InternalForwardContext {
  requestId?: string;
  traceparent?: string;
  userId?: string;
  sessionId?: string;
  isAdmin?: boolean;
  clientIp?: string;
  userAgent?: string;
}

@Injectable()
export class BlClient implements OnModuleDestroy {
  private readonly pool: Pool;
  private readonly basePath: string;
  private readonly token: string;
  private readonly circuitBreaker: GwCircuitBreaker;

  constructor(@Inject(BL_CLIENT_CONFIG) config: BlClientConfig) {
    const parsed = new URL(config.baseUrl);
    this.pool = new Pool(parsed.origin, {
      connections: 32,
      keepAliveTimeout: 30000,
    });
    this.basePath = parsed.pathname.replace(/\/$/, '');
    this.token = config.internalToken;
    this.circuitBreaker = config.circuitBreaker ?? new GwCircuitBreaker();
  }

  async getReadyz(traceCtx?: InternalForwardContext): Promise<ReadinessResponse> {
    return this.request('GET', '/internal/v1/readyz', {
      schema: ReadinessResponseSchema,
      ctx: traceCtx,
      allow503: true,
    });
  }

  async getMeta(traceCtx?: InternalForwardContext): Promise<SystemMetaResponse> {
    return this.request('GET', '/internal/v1/meta', {
      schema: SystemMetaResponseSchema,
      ctx: traceCtx,
    });
  }

  getCircuitState(): CircuitState {
    return this.circuitBreaker.getState();
  }

  getCircuitStateNumeric(): 0 | 1 | 2 {
    return this.circuitBreaker.getNumericState();
  }

  async getConfig(traceCtx?: InternalForwardContext, subjectId?: string): Promise<PublicConfigResponse> {
    const qs = subjectId ? `?subject_id=${encodeURIComponent(subjectId)}` : '';
    return this.request('GET', `/internal/v1/config${qs}`, {
      schema: PublicConfigResponseSchema,
      ctx: traceCtx,
    });
  }

  async getJwks(traceCtx?: InternalForwardContext): Promise<JwksResponse> {
    return this.request('GET', '/internal/v1/jwks', {
      schema: JwksResponseSchema,
      ctx: traceCtx,
    });
  }

  async forwardJson<T = unknown>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    opts?: {
      body?: unknown;
      ctx?: InternalForwardContext;
      extraHeaders?: Record<string, string>;
    },
  ): Promise<T> {
    return this.request<T>(method, path, {
      body: opts?.body,
      ctx: opts?.ctx,
      extraHeaders: opts?.extraHeaders,
    });
  }

  async forwardSsePost(
    path: string,
    body: unknown,
    ctx?: InternalForwardContext,
  ): Promise<AsyncIterable<Uint8Array>> {
    if (!this.circuitBreaker.canAttempt()) {
      throw new ServiceUnavailableException('Business logic circuit breaker is open.');
    }
    try {
      const headers: Record<string, string> = {
        accept: 'text/event-stream',
        'content-type': 'application/json',
        'x-internal-service-token': this.token,
        'x-request-id': ctx?.requestId ?? 'gw-internal',
      };
      if (ctx?.traceparent) headers['traceparent'] = ctx.traceparent;
      if (ctx?.userId) headers['x-auth-user-id'] = ctx.userId;
      if (ctx?.sessionId) headers['x-auth-session-id'] = ctx.sessionId;
      if (ctx?.isAdmin !== undefined) headers['x-auth-is-admin'] = ctx.isAdmin ? 'true' : 'false';
      if (ctx?.clientIp) headers['x-forwarded-for'] = ctx.clientIp;

      const res = await this.pool.request({
        path: `${this.basePath}${path}`,
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        headersTimeout: 10000,
        bodyTimeout: 30000,
      });

      if (res.statusCode >= 400) {
        if (res.statusCode >= 500) {
          this.circuitBreaker.recordFailure();
        } else {
          this.circuitBreaker.recordSuccess();
        }
        const text = await res.body.text();
        let parsedBody: unknown = null;
        try {
          parsedBody = text ? (JSON.parse(text) as unknown) : null;
        } catch {
          parsedBody = null;
        }
        throw new HttpException(
          typeof parsedBody === 'object' && parsedBody !== null
            ? (parsedBody as Record<string, unknown>)
            : { message: `Business logic returned HTTP ${res.statusCode}` },
          res.statusCode,
        );
      }

      this.circuitBreaker.recordSuccess();
      return res.body as AsyncIterable<Uint8Array>;
    } catch (err) {
      if (err instanceof HttpException) {
        throw err;
      }
      this.circuitBreaker.recordFailure();
      throw new ServiceUnavailableException(
        err instanceof Error ? `Business logic unreachable: ${err.message}` : 'Business logic unreachable',
      );
    }
  }

  async forwardRaw(
    method: 'GET' | 'PUT',
    path: string,
    opts?: {
      body?: Buffer;
      contentType?: string;
      ctx?: InternalForwardContext;
    },
  ): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; buffer: Buffer }> {
    if (!this.circuitBreaker.canAttempt()) {
      throw new ServiceUnavailableException('Business logic circuit breaker is open.');
    }
    try {
      const ctx = opts?.ctx;
      const headers: Record<string, string> = {
        'x-internal-service-token': this.token,
        'x-request-id': ctx?.requestId ?? 'gw-internal',
      };
      if (ctx?.traceparent) headers['traceparent'] = ctx.traceparent;
      if (ctx?.userId) headers['x-auth-user-id'] = ctx.userId;
      if (ctx?.sessionId) headers['x-auth-session-id'] = ctx.sessionId;
      if (ctx?.isAdmin !== undefined) headers['x-auth-is-admin'] = ctx.isAdmin ? 'true' : 'false';
      if (ctx?.clientIp) headers['x-forwarded-for'] = ctx.clientIp;
      if (opts?.contentType) headers['content-type'] = opts.contentType;

      const res = await this.pool.request({
        path: `${this.basePath}${path}`,
        method,
        headers,
        body: opts?.body,
        headersTimeout: 5000,
        bodyTimeout: 15000,
      });

      const arr = await res.body.arrayBuffer();
      const buffer = Buffer.from(arr);
      if (res.statusCode >= 500) {
        this.circuitBreaker.recordFailure();
      } else {
        this.circuitBreaker.recordSuccess();
      }
      if (res.statusCode >= 400) {
        let parsedBody: unknown = null;
        try {
          parsedBody = JSON.parse(buffer.toString('utf8'));
        } catch {
          parsedBody = null;
        }
        throw new HttpException(
          typeof parsedBody === 'object' && parsedBody !== null
            ? (parsedBody as Record<string, unknown>)
            : { message: `Business logic returned HTTP ${res.statusCode}` },
          res.statusCode,
        );
      }
      return { status: res.statusCode, headers: res.headers, buffer };
    } catch (err) {
      if (err instanceof HttpException) {
        throw err;
      }
      this.circuitBreaker.recordFailure();
      throw new ServiceUnavailableException(
        err instanceof Error ? `Business logic unreachable: ${err.message}` : 'Business logic unreachable',
      );
    }
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    opts?: {
      schema?: z.ZodType<T>;
      body?: unknown;
      ctx?: InternalForwardContext;
      extraHeaders?: Record<string, string>;
      allow503?: boolean;
    },
  ): Promise<T> {
    if (!this.circuitBreaker.canAttempt()) {
      throw new ServiceUnavailableException('Business logic circuit breaker is open.');
    }
    try {
      const ctx = opts?.ctx;
      const headers: Record<string, string> = {
        accept: 'application/json',
        'x-internal-service-token': this.token,
        'x-request-id': ctx?.requestId ?? 'gw-internal',
        ...(opts?.extraHeaders ?? {}),
      };
      if (ctx?.traceparent) headers['traceparent'] = ctx.traceparent;
      if (ctx?.userId) headers['x-auth-user-id'] = ctx.userId;
      if (ctx?.sessionId) headers['x-auth-session-id'] = ctx.sessionId;
      if (ctx?.isAdmin !== undefined) headers['x-auth-is-admin'] = ctx.isAdmin ? 'true' : 'false';
      if (ctx?.clientIp) headers['x-forwarded-for'] = ctx.clientIp;
      if (ctx?.userAgent) headers['user-agent'] = ctx.userAgent;

      let encodedBody: string | undefined;
      if (opts?.body !== undefined && method !== 'GET') {
        headers['content-type'] = 'application/json';
        encodedBody = JSON.stringify(opts.body);
      }

      const res = await this.pool.request({
        path: `${this.basePath}${path}`,
        method,
        headers,
        body: encodedBody,
        headersTimeout: 5000,
        bodyTimeout: 15000,
      });

      const text = await res.body.text();
      const parsedBody = text ? (JSON.parse(text) as unknown) : null;

      if (res.statusCode >= 500 && !(opts?.allow503 && res.statusCode === 503)) {
        this.circuitBreaker.recordFailure();
      } else if (res.statusCode < 500) {
        this.circuitBreaker.recordSuccess();
      }

      if (res.statusCode >= 400 && !(opts?.allow503 && res.statusCode === 503)) {
        throw new HttpException(
          typeof parsedBody === 'object' && parsedBody !== null
            ? (parsedBody as Record<string, unknown>)
            : { message: `Business logic returned HTTP ${res.statusCode}` },
          res.statusCode,
        );
      }

      return opts?.schema ? opts.schema.parse(parsedBody) : (parsedBody as T);
    } catch (err) {
      if (err instanceof HttpException) {
        throw err;
      }
      this.circuitBreaker.recordFailure();
      throw new ServiceUnavailableException(
        err instanceof Error ? `Business logic unreachable: ${err.message}` : 'Business logic unreachable',
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.close();
  }
}
