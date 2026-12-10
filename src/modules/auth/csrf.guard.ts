import crypto from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

export const GW_CORS_ORIGINS = Symbol('GW_CORS_ORIGINS');

/**
 * Double-submit CSRF & strict Origin validation for cookie-authenticated mutations (NFR-SEC-003).
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(@Inject(GW_CORS_ORIGINS) private readonly allowedOrigins: string[]) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<
      FastifyRequest & { cookies?: Record<string, string | undefined> }
    >();
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return true;
    }

    // Stateless signed external callbacks/unsubscribes authenticate via HMAC / signed tokens (NFR-SEC-013, FR-NOTF-003, FR-BILL-012)
    const rawUrl = req.url || '';
    if (
      rawUrl.startsWith('/api/v1/webhooks/') ||
      rawUrl.startsWith('/api/v1/unsubscribe/') ||
      rawUrl.startsWith('/api/v1/ads/ssv')
    ) {
      return true;
    }

    // Explicit Bearer-token clients (Desktop / Mobile / API scripts) are immune to cookie CSRF
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      return true;
    }

    const originHeader = req.headers.origin;
    if (typeof originHeader === 'string' && this.allowedOrigins.length > 0 && !this.allowedOrigins.includes(originHeader)) {
      throw new ForbiddenException(`Origin '${originHeader}' is not permitted.`);
    }

    const hasSessionCookie = Boolean(req.cookies?.['ffapp_access'] || req.cookies?.['ffapp_refresh']);
    if (!hasSessionCookie) {
      return true;
    }

    const cookieCsrf = req.cookies?.['ffapp_csrf'];
    const headerCsrfRaw = req.headers['x-csrf-token'];
    const headerCsrf = Array.isArray(headerCsrfRaw) ? headerCsrfRaw[0] : headerCsrfRaw;
    if (!cookieCsrf || !headerCsrf) {
      throw new ForbiddenException('Missing X-CSRF-Token header or CSRF cookie.');
    }

    const a = Buffer.from(cookieCsrf, 'utf8');
    const b = Buffer.from(headerCsrf, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new ForbiddenException('CSRF token mismatch.');
    }

    return true;
  }
}
