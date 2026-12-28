# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim AS build
WORKDIR /app

RUN npm install --global pnpm@12.16.1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/reviewer/package.json apps/reviewer/package.json
COPY packages/agent/package.json packages/agent/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/github/package.json packages/github/package.json

RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @randbemerkung/reviewer build \
 && pnpm --filter @randbemerkung/reviewer deploy --prod /prod/reviewer

FROM node:24-bookworm-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8790 \
    DATABASE_PATH=/data/randbemerkung.db \
    MIGRATIONS_DIR=/app/migrations

RUN groupadd --system app \
 && useradd --system --gid app --home-dir /app app \
 && mkdir -p /data \
 && chown -R app:app /app /data

COPY --from=build --chown=app:app /prod/reviewer /app
COPY --from=build --chown=app:app /app/packages/db/drizzle /app/migrations

USER app
EXPOSE 8790
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8790/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "/app/dist/index.mjs"]
