import fs from 'node:fs';
import path from 'node:path';
import 'reflect-metadata';
import { createGatewayApp } from '../src/main';
import { parseGwEnv } from '../src/config/env.schema';
import { buildOpenApiDocument } from '../src/openapi';

async function main() {
  const env = parseGwEnv({
    NODE_ENV: 'test',
    PORT: '4000',
    APP_VERSION: '0.1.0',
    BL_BASE_URL: 'http://127.0.0.1:4100',
    INTERNAL_SERVICE_TOKEN: 'openapi-export-dummy-token-1234',
    REDIS_URL: 'redis://127.0.0.1:6379',
    LOG_LEVEL: 'error',
  });

  const app = await createGatewayApp(env, {
    redisPing: { ping: async () => ({ status: 'ok', latency_ms: 0 }) },
  });
  await app.init();

  const doc = buildOpenApiDocument(app, env.APP_VERSION);
  const outPath = path.resolve(__dirname, '../openapi.json');
  fs.writeFileSync(outPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  console.log(`Exported OpenAPI ${doc.openapi} spec to ${outPath}`);

  await app.close();
}

void main();
