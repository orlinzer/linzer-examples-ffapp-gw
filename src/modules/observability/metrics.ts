import {
  Controller,
  Get,
  Header,
  HttpException,
  Inject,
  Injectable,
  Optional,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { ApiOperation, ApiProduces, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Observable, tap } from 'rxjs';
import { BlClient } from '../../client/bl.client';
import { GW_META_INFO } from '../health/health.controller';

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*\b/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

function scrubTraceString(value: string): string {
  return value
    .replace(JWT_RE, '[REDACTED_TOKEN]')
    .replace(BEARER_RE, 'Bearer [REDACTED_TOKEN]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]');
}

export const GW_OTLP_ENDPOINT = Symbol('GW_OTLP_ENDPOINT');

/**
 * Edge Gateway Prometheus & OTLP trace span collector (NFR-OBS-001 / NFR-OBS-002).
 */
@Injectable()
export class GwMetricsService {
  private readonly requestCounts = new Map<string, number>();
  private readonly durationSumsMs = new Map<string, number>();
  private readonly durationCounts = new Map<string, number>();
  private errors5xxTotal = 0;

  constructor(
    @Inject(BlClient) private readonly blClient: BlClient,
    @Inject(GW_META_INFO) private readonly metaInfo: { version: string },
    @Optional() @Inject(GW_OTLP_ENDPOINT) private readonly otlpEndpoint?: string,
  ) {}

  recordRequest(
    method: string,
    route: string,
    statusCode: number,
    durationMs: number,
    traceCtx?: { requestId?: string; traceparent?: string },
  ): void {
    const cleanMethod = method.toUpperCase();
    const cleanRoute = route.split('?')[0] || '/';
    const key = `${cleanMethod}|${cleanRoute}|${statusCode}`;
    this.requestCounts.set(key, (this.requestCounts.get(key) ?? 0) + 1);

    const durKey = `${cleanMethod}|${cleanRoute}`;
    this.durationSumsMs.set(durKey, (this.durationSumsMs.get(durKey) ?? 0) + durationMs);
    this.durationCounts.set(durKey, (this.durationCounts.get(durKey) ?? 0) + 1);

    if (statusCode >= 500) {
      this.errors5xxTotal += 1;
    }

    if (this.otlpEndpoint && cleanRoute !== '/metrics') {
      void this.emitTraceSpan(cleanMethod, cleanRoute, statusCode, durationMs, traceCtx);
    }
  }

  private async emitTraceSpan(
    method: string,
    route: string,
    statusCode: number,
    durationMs: number,
    traceCtx?: { requestId?: string; traceparent?: string },
  ): Promise<void> {
    if (!this.otlpEndpoint) return;
    try {
      const url = `${this.otlpEndpoint.replace(/\/$/, '')}/v1/traces`;
      const endNs = BigInt(Date.now()) * 1_000_000n;
      const startNs = endNs - BigInt(Math.max(1, Math.round(durationMs * 1_000_000)));
      const scrubbed = {
        method: scrubTraceString(method),
        route: scrubTraceString(route),
        status_code: statusCode,
        request_id: scrubTraceString(traceCtx?.requestId ?? 'gw-trace'),
        traceparent: scrubTraceString(traceCtx?.traceparent ?? ''),
      };
      await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(1500),
        body: JSON.stringify({
          resourceSpans: [
            {
              resource: {
                attributes: [
                  { key: 'service.name', value: { stringValue: 'linzer-examples-ffapp-gw' } },
                  { key: 'service.version', value: { stringValue: this.metaInfo.version } },
                ],
              },
              scopeSpans: [
                {
                  spans: [
                    {
                      name: `${method} ${route}`,
                      startTimeUnixNano: startNs.toString(),
                      endTimeUnixNano: endNs.toString(),
                      attributes: [
                        { key: 'http.method', value: { stringValue: String(scrubbed.method) } },
                        { key: 'http.target', value: { stringValue: String(scrubbed.route) } },
                        { key: 'http.status_code', value: { intValue: String(statusCode) } },
                        { key: 'linzer.request_id', value: { stringValue: String(scrubbed.request_id) } },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }),
      });
    } catch {
      // Non-blocking best-effort telemetry export
    }
  }

  renderPrometheusMetrics(): string {
    const lines: string[] = [
      '# HELP gw_http_requests_total Total HTTP requests handled by Edge Gateway',
      '# TYPE gw_http_requests_total counter',
    ];

    for (const [key, value] of this.requestCounts.entries()) {
      const [method, route, status] = key.split('|');
      lines.push(
        `gw_http_requests_total{method="${method}",route="${route}",status="${status}"} ${value}`,
      );
    }

    lines.push(
      '# HELP gw_http_request_duration_ms HTTP request duration in milliseconds',
      '# TYPE gw_http_request_duration_ms summary',
    );
    for (const [key, sum] of this.durationSumsMs.entries()) {
      const [method, route] = key.split('|');
      const count = this.durationCounts.get(key) ?? 0;
      lines.push(`gw_http_request_duration_ms_sum{method="${method}",route="${route}"} ${sum.toFixed(3)}`);
      lines.push(`gw_http_request_duration_ms_count{method="${method}",route="${route}"} ${count}`);
    }

    lines.push(
      '# HELP gw_http_errors_5xx_total Total 5xx responses observed at Edge Gateway',
      '# TYPE gw_http_errors_5xx_total counter',
      `gw_http_errors_5xx_total ${this.errors5xxTotal}`,
      '# HELP gw_bl_circuit_breaker_state Outbound BL circuit breaker state (0=closed, 1=open, 2=half_open)',
      '# TYPE gw_bl_circuit_breaker_state gauge',
      `gw_bl_circuit_breaker_state ${this.blClient.getCircuitStateNumeric()}`,
      '# HELP gw_process_resident_memory_bytes Gateway resident set size in bytes',
      '# TYPE gw_process_resident_memory_bytes gauge',
      `gw_process_resident_memory_bytes ${process.memoryUsage().rss}`,
    );

    return `${lines.join('\n')}\n`;
  }
}

@Injectable()
export class GwMetricsInterceptor implements NestInterceptor {
  constructor(@Inject(GwMetricsService) private readonly metrics: GwMetricsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const started = process.hrtime.bigint();
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const res = context.switchToHttp().getResponse<FastifyReply>();
    const route = req.routeOptions?.url || req.url || '/';

    return next.handle().pipe(
      tap({
        next: () => {
          const durationMs = Number(process.hrtime.bigint() - started) / 1_000_000;
          this.metrics.recordRequest(req.method, route, res.statusCode || 200, durationMs, {
            requestId: typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : req.id,
            traceparent: typeof req.headers['traceparent'] === 'string' ? req.headers['traceparent'] : undefined,
          });
        },
        error: (err: unknown) => {
          const durationMs = Number(process.hrtime.bigint() - started) / 1_000_000;
          const status = err instanceof HttpException ? err.getStatus() : 500;
          this.metrics.recordRequest(req.method, route, status, durationMs, {
            requestId: typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : req.id,
            traceparent: typeof req.headers['traceparent'] === 'string' ? req.headers['traceparent'] : undefined,
          });
        },
      }),
    );
  }
}

@ApiTags('Health')
@Controller()
export class MetricsController {
  constructor(@Inject(GwMetricsService) private readonly metrics: GwMetricsService) {}

  @Get('metrics')
  @Header('content-type', 'text/plain; version=0.0.4; charset=utf-8')
  @ApiOperation({ summary: 'Prometheus text metrics endpoint for Edge Gateway (NFR-OBS-001)' })
  @ApiProduces('text/plain')
  @ApiResponse({ status: 200, description: 'Prometheus metrics payload' })
  getMetrics(): string {
    return this.metrics.renderPrometheusMetrics();
  }
}
