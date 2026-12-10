import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { PublicConfigResponse } from '@ffapp/contracts';
import { BlClient } from '../client/bl.client';

function parseSemverTuple(v: string): [number, number, number] {
  const cleaned = v.trim().replace(/^v/i, '').split('-')[0] ?? '0.0.0';
  const [maj = '0', min = '0', pat = '0'] = cleaned.split('.');
  return [Number.parseInt(maj, 10) || 0, Number.parseInt(min, 10) || 0, Number.parseInt(pat, 10) || 0];
}

function isSemverAtLeast(current: string, minimum: string): boolean {
  const [cMaj, cMin, cPat] = parseSemverTuple(current);
  const [mMaj, mMin, mPat] = parseSemverTuple(minimum);
  if (cMaj !== mMaj) return cMaj > mMaj;
  if (cMin !== mMin) return cMin > mMin;
  return cPat >= mPat;
}

type SupportedPlatform = keyof PublicConfigResponse['min_client_versions'];

const EXEMPT_PREFIXES = [
  '/healthz',
  '/readyz',
  '/metrics',
  '/ads.txt',
  '/.well-known/',
  '/api/v1/meta',
  '/api/v1/config',
  '/api/v1/admin',
];

const SUPPORTED_PLATFORMS = new Set<SupportedPlatform>(['web', 'desktop', 'ios', 'android']);

/**
 * Edge force-update version enforcement gate (FR-SUP-006 / HTTP 426 Upgrade Required).
 * Compares optional X-Client-Platform + X-Client-Version headers against centralized config.
 */
@Injectable()
export class ClientVersionGuard implements CanActivate {
  private cachedVersions: PublicConfigResponse['min_client_versions'] | null = null;
  private cacheExpiresAtMs = 0;

  constructor(@Inject(BlClient) private readonly blClient: BlClient) {}

  invalidateCache(): void {
    this.cachedVersions = null;
    this.cacheExpiresAtMs = 0;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const rawUrl = (req.url || '').split('?')[0] ?? '';

    if (EXEMPT_PREFIXES.some((prefix) => rawUrl === prefix || rawUrl.startsWith(prefix))) {
      return true;
    }

    const platformRaw = req.headers['x-client-platform'];
    const versionRaw = req.headers['x-client-version'];
    const platform = Array.isArray(platformRaw) ? platformRaw[0] : platformRaw;
    const version = Array.isArray(versionRaw) ? versionRaw[0] : versionRaw;

    if (!platform || !version || !SUPPORTED_PLATFORMS.has(platform as SupportedPlatform)) {
      return true;
    }

    const minVersions = await this.getMinVersions();
    const minRequired = minVersions?.[platform as SupportedPlatform];
    if (minRequired && !isSemverAtLeast(version, minRequired)) {
      throw new HttpException(
        {
          error_code: 'UPGRADE_REQUIRED',
          title: 'Upgrade Required',
          detail: `Client ${platform} version ${version} is below minimum required ${minRequired}.`,
          min_version: minRequired,
          platform,
        },
        426,
      );
    }

    return true;
  }

  private async getMinVersions(): Promise<PublicConfigResponse['min_client_versions'] | null> {
    const now = Date.now();
    if (this.cachedVersions && now < this.cacheExpiresAtMs) {
      return this.cachedVersions;
    }
    try {
      const cfg = await this.blClient.getConfig();
      this.cachedVersions = cfg.min_client_versions;
      this.cacheExpiresAtMs = now + 15_000;
      return this.cachedVersions;
    } catch {
      // Fail open on transient config fetch error so edge traffic is not blocked
      return this.cachedVersions;
    }
  }
}
