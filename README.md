# linzer-examples-ffapp-gw

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

Stateless Public API, OpenAPI `3.1.0` & WebSocket Gateway for **Linzer Examples Full Featured Application** (**Linzer Hub**).

Orchestrated by [`linzer-examples-ffapp`](https://github.com/orlinzer/linzer-examples-ffapp) — see the [Usage & Getting Started Guide](https://github.com/orlinzer/linzer-examples-ffapp/blob/dev/docs/usage/README.md).

---

## Architecture (`ADR-007`)

- **Strict Edge Isolation:** Terminates public HTTP/WebSocket traffic on `:4000`, validates inputs, enforces Helmet/CORS headers and RFC 9457 `application/problem+json` error envelopes, and forwards trusted requests to internal Business Logic (`-bl`) via `undici` (`BlClient`).
- **Zero Database Drivers:** `.dependency-cruiser.cjs` forbids importing PostgreSQL (`pg`), `drizzle-orm`, or `-bl` internals inside `-gw`.

### Live Endpoints

- `GET /healthz` — Gateway process liveness
- `GET /readyz` — Readiness probe (Redis + downstream `-bl` & PostgreSQL)
- `GET /api/v1/meta` — System architecture & live seeded counts via `-bl`
- `GET /api/v1/config` — Public remote configuration, feature flags & legal document versions
- `GET /api/v1/openapi.json` — Live OpenAPI `3.1.0` JSON schema
- `GET /.well-known/security.txt` & `GET /.well-known/jwks.json` — RFC 9116 disclosure & JWKS keyset

---

## Prerequisites & Local Run

- **Node.js `24` LTS** & **npm**
- Running **Redis 7.4** (`127.0.0.1:6379`) and **Business Logic (`-bl`)** (`127.0.0.1:4100`)

```sh
npm ci

export BL_BASE_URL="http://127.0.0.1:4100"
export REDIS_URL="redis://127.0.0.1:6379"
export INTERNAL_SERVICE_TOKEN="linzer-ffapp-internal-dev-token-change-me"
export CORS_ALLOWED_ORIGINS="https://localhost:8443,http://127.0.0.1:3000,http://127.0.0.1:5173"

npm run build
npm start
```

### Scripts & OpenAPI Export

```sh
npm run verify          # Runs build + typecheck + depcruise boundary check + Vitest
npm run openapi:export  # Regenerates ./openapi.json from NestJS Swagger decorators
```

---

## License

This repository is licensed under the [MIT License](./LICENSE).
