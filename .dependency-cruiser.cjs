/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'gateway-no-direct-database-drivers',
      severity: 'error',
      comment: 'Gateway (-gw) must never import database drivers, ORMs, S3 SDKs, or BullMQ workers directly (ARC-018 / ADR-007).',
      from: { path: '^src' },
      to: {
        path: 'node_modules/(pg|drizzle-orm|drizzle-kit|@aws-sdk|bullmq|@node-rs)',
      },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
  },
};
