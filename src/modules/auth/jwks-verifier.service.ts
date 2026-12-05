import crypto, { type KeyObject } from 'node:crypto';
import type { JwksKey, JwksResponse } from '@ffapp/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { BlClient } from '../../client/bl.client';

export const JWKS_FETCH_PORT = Symbol('JWKS_FETCH_PORT');

export interface JwksFetchPort {
  getJwks(): Promise<JwksResponse>;
}

export interface VerifiedJwtClaims {
  sub: string;
  sid: string;
  is_admin: boolean;
  is_guest: boolean;
  jti: string;
  iat: number;
  exp: number;
}

function b64UrlToBuf(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

/**
 * Verifies Ed25519 JWTs at Gateway edge using cached JWKS from -bl,
 * refreshing automatically when an unknown kid appears (zero-downtime key rotation, NFR-SEC-004).
 */
@Injectable()
export class JwksVerifierService {
  private readonly keyCache = new Map<string, KeyObject>();

  constructor(
    @Inject(BlClient) private readonly blClient: BlClient,
    @Optional() @Inject(JWKS_FETCH_PORT) private readonly jwksOverride?: JwksFetchPort,
  ) {}

  private cacheKeys(keys: JwksKey[]): void {
    for (const k of keys) {
      if (k.kty === 'OKP' && k.crv === 'Ed25519' && k.x) {
        const keyObj = crypto.createPublicKey({
          key: { kty: 'OKP', crv: 'Ed25519', x: k.x },
          format: 'jwk',
        });
        this.keyCache.set(k.kid, keyObj);
      }
    }
  }

  async refreshKeys(): Promise<JwksResponse> {
    const jwks = this.jwksOverride
      ? await this.jwksOverride.getJwks()
      : await this.blClient.getJwks();
    this.cacheKeys(jwks.keys);
    return jwks;
  }

  async verifyToken(token: string): Promise<VerifiedJwtClaims | null> {
    const parts = token.split('.');
    if (parts.length !== 3) {
      return null;
    }
    const [headerB64, payloadB64, sigB64] = parts as [string, string, string];

    try {
      const header = JSON.parse(b64UrlToBuf(headerB64).toString('utf8')) as { alg?: string; kid?: string };
      if (header.alg !== 'EdDSA' || !header.kid) {
        return null;
      }

      let publicKey = this.keyCache.get(header.kid);
      if (!publicKey) {
        await this.refreshKeys();
        publicKey = this.keyCache.get(header.kid);
      }
      if (!publicKey) {
        return null;
      }

      const verified = crypto.verify(
        null,
        Buffer.from(`${headerB64}.${payloadB64}`, 'utf8'),
        publicKey,
        b64UrlToBuf(sigB64),
      );
      if (!verified) {
        return null;
      }

      const claims = JSON.parse(b64UrlToBuf(payloadB64).toString('utf8')) as VerifiedJwtClaims;
      if (!claims.sub || !claims.sid || !claims.exp || claims.exp <= Math.floor(Date.now() / 1000)) {
        return null;
      }
      return claims;
    } catch {
      return null;
    }
  }
}
