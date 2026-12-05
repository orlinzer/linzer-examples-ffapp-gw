import crypto from 'node:crypto';
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Observable } from 'rxjs';

@Injectable()
export class RequestIdInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();

    const existingId = req.headers['x-request-id'];
    const reqId = typeof existingId === 'string' && existingId.length > 0 ? existingId : crypto.randomUUID();
    req.headers['x-request-id'] = reqId;

    const traceIdHex = reqId.replace(/-/g, '').padEnd(32, '0').slice(0, 32);
    const spanIdHex = crypto.randomBytes(8).toString('hex');
    if (!req.headers['traceparent']) {
      req.headers['traceparent'] = `00-${traceIdHex}-${spanIdHex}-01`;
    }

    void reply.header('x-request-id', reqId);
    void reply.header('traceparent', String(req.headers['traceparent']));
    return next.handle();
  }
}
