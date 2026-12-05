import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { BL_CLIENT_CONFIG, BlClient } from './client/bl.client';
import { GwProblemDetailsFilter } from './common/problem-details.filter';
import { RequestIdInterceptor } from './common/request-id.interceptor';
import { parseGwEnv, type GwEnv } from './config/env.schema';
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
}

@Module({})
export class AppModule {
  static register(envInput?: GwEnv, overrides?: AppModuleOverrides): DynamicModule {
    const env = envInput ?? parseGwEnv(process.env);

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
              '*.secret',
              '*.token',
            ],
          },
        }),
      ],
      controllers: [HealthController, MetaController, WellKnownController],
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
          provide: GW_REDIS_PING,
          useFactory: () => overrides?.redisPing ?? new IoredisHealthAdapter(env.REDIS_URL),
        },
        BlClient,
        { provide: APP_FILTER, useClass: GwProblemDetailsFilter },
        { provide: APP_INTERCEPTOR, useClass: RequestIdInterceptor },
      ],
    };
  }
}
