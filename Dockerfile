# Build context is root linzer-examples-ffapp directory
FROM node:24-alpine AS builder
WORKDIR /workspace

COPY linzer-examples-ffapp-shared/package*.json ./linzer-examples-ffapp-shared/
COPY linzer-examples-ffapp-shared/tsconfig.base.json ./linzer-examples-ffapp-shared/
COPY linzer-examples-ffapp-shared/packages/contracts ./linzer-examples-ffapp-shared/packages/contracts
COPY linzer-examples-ffapp-gw/package*.json ./linzer-examples-ffapp-gw/

RUN cd linzer-examples-ffapp-shared && npm install --workspace=@ffapp/contracts --include-workspace-root && npm run build -w @ffapp/contracts
RUN cd linzer-examples-ffapp-gw && npm install

COPY linzer-examples-ffapp-gw/ ./linzer-examples-ffapp-gw/
RUN cd linzer-examples-ffapp-gw && npm run build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN addgroup -S appgroup && adduser -S appuser -G appgroup

COPY --from=builder /workspace/linzer-examples-ffapp-shared/packages/contracts /shared/packages/contracts
COPY --from=builder /workspace/linzer-examples-ffapp-gw/package*.json ./
COPY --from=builder /workspace/linzer-examples-ffapp-gw/node_modules ./node_modules
COPY --from=builder /workspace/linzer-examples-ffapp-gw/dist ./dist

RUN rm -rf ./node_modules/@ffapp/contracts && mkdir -p ./node_modules/@ffapp && cp -r /shared/packages/contracts ./node_modules/@ffapp/contracts
RUN chown -R appuser:appgroup /app

USER appuser
EXPOSE 4000
CMD ["node", "dist/main.js"]
