import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Observable, tap } from 'rxjs';

/**
 * Emits RFC 8594 Deprecation and Sunset headers when a route opts in (TEC-005).
 */
@Injectable()
export class DeprecationInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      tap(() => {
        const res = context.switchToHttp().getResponse<FastifyReply>();
        const req = context.switchToHttp().getRequest<{ url?: string }>();
        if (req.url?.startsWith('/api/v1/dev/simulators/')) {
          void res.header('Deprecation', 'true');
          void res.header('Sunset', 'Wed, 31 Dec 2026 23:59:59 GMT');
        }
      }),
    );
  }
}
