import '@fastify/cookie';
import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { JwksVerifierService, type VerifiedJwtClaims } from './jwks-verifier.service';

export interface AuthenticatedFastifyRequest extends FastifyRequest {
  authUser?: VerifiedJwtClaims;
}

/**
 * Edge JWT verification guard extracting Bearer header or HttpOnly ffapp_access cookie.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(JwksVerifierService) private readonly jwksVerifier: JwksVerifierService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedFastifyRequest>();
    const authHeader = req.headers.authorization;
    let token: string | undefined;

    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    } else if (req.cookies?.['ffapp_access']) {
      token = req.cookies['ffapp_access'];
    }

    if (!token) {
      throw new UnauthorizedException('Authentication token required.');
    }

    const claims = await this.jwksVerifier.verifyToken(token);
    if (!claims) {
      throw new UnauthorizedException('Authentication token is invalid or expired.');
    }

    req.authUser = claims;
    return true;
  }
}
