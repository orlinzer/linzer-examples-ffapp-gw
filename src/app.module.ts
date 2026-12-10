import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { BL_CLIENT_CONFIG, BlClient } from './client/bl.client';
import { ClientVersionGuard } from './common/client-version.guard';
import { GwProblemDetailsFilter } from './common/problem-details.filter';
import { DeprecationInterceptor } from './common/deprecation.interceptor';
import { RequestIdInterceptor } from './common/request-id.interceptor';
import { parseGwEnv, type GwEnv } from './config/env.schema';
import { AccountController } from './modules/auth/account.controller';
import { AuthController } from './modules/auth/auth.controller';
import { CsrfGuard, GW_CORS_ORIGINS } from './modules/auth/csrf.guard';
import { JWKS_FETCH_PORT, JwksVerifierService, type JwksFetchPort } from './modules/auth/jwks-verifier.service';
import {
  GW_RATE_LIMITER,
  RateLimitGuard,
  RedisRateLimiterAdapter,
  type RateLimiterPort,
} from './modules/auth/rate-limit.guard';
import {
  GW_META_INFO,
  GW_REDIS_PING,
  HealthController,
  IoredisHealthAdapter,
  type RedisHealthPort,
} from './modules/health/health.controller';
import { MetaController } from './modules/meta/meta.controller';
import {
  GW_OTLP_ENDPOINT,
  GwMetricsInterceptor,
  GwMetricsService,
  MetricsController,
} from './modules/observability/metrics';
import { OpsController } from './modules/ops/ops.controller';
import { AdminController } from './modules/admin/admin.controller';
import { AiController } from './modules/ai/ai.controller';
import { BillingController } from './modules/billing/billing.controller';
import { ExtensionsController } from './modules/extensions/extensions.controller';
import { RealtimeController } from './modules/realtime/realtime.controller';
import { RtcController } from './modules/rtc/rtc.controller';
import { Stage4Controller } from './modules/stage4/stage4.controller';
import { GW_REALTIME_CONFIG, RealtimeService } from './modules/realtime/realtime.service';
import { AdsPolicyController } from './modules/wellknown/ads-policy.controller';
import { WellKnownController } from './modules/wellknown/wellknown.controller';
import {
  GW_IDEMPOTENCY_STORE,
  IdempotencyInterceptor,
  RedisIdempotencyStoreAdapter,
} from './modules/workspace/idempotency.interceptor';
import { WorkspaceController } from './modules/workspace/workspace.controller';

export interface AppModuleOverrides {
  redisPing?: RedisHealthPort;
  jwksFetch?: JwksFetchPort;
  rateLimiter?: RateLimiterPort;
}

@Module({})
export class AppModule {
  static register(envInput?: GwEnv, overrides?: AppModuleOverrides): DynamicModule {
    const env = envInput ?? parseGwEnv(process.env);
    const allowedOrigins = env.CORS_ALLOWED_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter(Boolean);

    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level: env.LOG_LEVEL,
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              '*.password',
              '*.new_password',
              '*.secret',
              '*.token',
              '*.refresh_token',
              '*.access_token',
            ],
          },
        }),
      ],
      controllers: [
        HealthController,
        MetricsController,
        MetaController,
        WellKnownController,
        AdsPolicyController,
        AuthController,
        AccountController,
        WorkspaceController,
        AdminController,
        RealtimeController,
        Stage4Controller,
        BillingController,
        OpsController,
        AiController,
        RtcController,
        ExtensionsController,
      ],
      providers: [
        {
          provide: BL_CLIENT_CONFIG,
          useValue: {
            baseUrl: env.BL_BASE_URL,
            internalToken: env.INTERNAL_SERVICE_TOKEN,
          },
        },
        {
          provide: GW_META_INFO,
          useValue: { version: env.APP_VERSION },
        },
        {
          provide: GW_CORS_ORIGINS,
          useValue: allowedOrigins,
        },
        {
          provide: GW_REDIS_PING,
          useFactory: () => overrides?.redisPing ?? new IoredisHealthAdapter(env.REDIS_URL),
        },
        {
          provide: GW_RATE_LIMITER,
          useFactory: () => overrides?.rateLimiter ?? new RedisRateLimiterAdapter(env.REDIS_URL, env.NODE_ENV),
        },
        {
          provide: GW_IDEMPOTENCY_STORE,
          useFactory: () => new RedisIdempotencyStoreAdapter(env.REDIS_URL, env.NODE_ENV),
        },
        {
          provide: GW_REALTIME_CONFIG,
          useValue: { redisUrl: env.REDIS_URL, nodeEnv: env.NODE_ENV },
        },
        {
          provide: GW_OTLP_ENDPOINT,
          useValue: env.OTEL_EXPORTER_OTLP_ENDPOINT,
        },
        ...(overrides?.jwksFetch
          ? [{ provide: JWKS_FETCH_PORT, useValue: overrides.jwksFetch }]
          : []),
        BlClient,
        JwksVerifierService,
        IdempotencyInterceptor,
        RealtimeService,
        GwMetricsService,
        ClientVersionGuard,
        { provide: APP_GUARD, useExisting: ClientVersionGuard },
        { provide: APP_GUARD, useClass: CsrfGuard },
        { provide: APP_GUARD, useClass: RateLimitGuard },
        { provide: APP_INTERCEPTOR, useClass: GwMetricsInterceptor },
        { provide: APP_INTERCEPTOR, useClass: DeprecationInterceptor },
        { provide: APP_FILTER, useClass: GwProblemDetailsFilter },
        { provide: APP_INTERCEPTOR, useClass: RequestIdInterceptor },
      ],
    };
  }
}
