import { describe, expect, it } from 'vitest';
import { parseGwEnv } from '../src/config/env.schema';

describe('-gw fail-fast environment validation', () => {
  it('throws diagnostic error when BL_BASE_URL or token is missing', () => {
    expect(() => parseGwEnv({})).toThrow(/Invalid linzer-examples-ffapp-gw environment configuration/);
  });

  it('validates Gateway configuration cleanly without any DATABASE_URL', () => {
    const parsed = parseGwEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      APP_VERSION: '0.1.0',
      BL_BASE_URL: 'http://bl:4100',
      INTERNAL_SERVICE_TOKEN: '0123456789abcdef0123456789abcdef',
      REDIS_URL: 'redis://redis:6379',
    });
    expect(parsed.PORT).toBe(4000);
    expect(parsed.BL_BASE_URL).toBe('http://bl:4100');
  });
});
