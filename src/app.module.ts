import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { BL_CLIENT_CONFIG, BlClient } from './client/bl.client';
import { GwProblemDetailsFilter } from './common/problem-details.filter';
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
import { WellKnownController } from './modules/wellknown/wellknown.controller';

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
        MetaController,
        WellKnownController,
        AuthController,
        AccountController,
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
        ...(overrides?.jwksFetch
          ? [{ provide: JWKS_FETCH_PORT, useValue: overrides.jwksFetch }]
          : []),
        BlClient,
        JwksVerifierService,
        { provide: APP_GUARD, useClass: CsrfGuard },
        { provide: APP_GUARD, useClass: RateLimitGuard },
        { provide: APP_FILTER, useClass: GwProblemDetailsFilter },
        { provide: APP_INTERCEPTOR, useClass: RequestIdInterceptor },
      ],
    };
  }
}
