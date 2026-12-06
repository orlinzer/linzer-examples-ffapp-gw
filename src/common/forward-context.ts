import type { InternalForwardContext } from '../client/bl.client';
import type { AuthenticatedFastifyRequest } from '../modules/auth/auth.guard';

export function buildForwardContext(req: AuthenticatedFastifyRequest): InternalForwardContext {
  return {
    requestId: typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : req.id,
    traceparent: typeof req.headers['traceparent'] === 'string' ? req.headers['traceparent'] : undefined,
    userId: req.authUser?.sub,
    sessionId: req.authUser?.sid,
    isAdmin: req.authUser?.is_admin,
    clientIp: req.ip || '127.0.0.1',
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : 'unknown',
  };
}
