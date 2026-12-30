# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim AS build
WORKDIR /app

RUN npm install --global pnpm@12.16.1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/reviewer/package.json apps/reviewer/package.json
COPY packages/agent/package.json packages/agent/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/github/package.json packages/github/package.json

RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @randbemerkung/web build \
 && pnpm --filter @randbemerkung/web deploy --prod /prod/web

FROM node:24-bookworm-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

RUN mkdir -p /data \
 && chown -R node:node /data /app

# Production dependencies (including better-sqlite3) keep the bundled
# create-admin.mjs working; source/config files from the deploy tree are skipped.
COPY --from=build --chown=node:node /prod/web/node_modules /app/node_modules
COPY --from=build --chown=node:node /prod/web/package.json /app/package.json
COPY --from=build --chown=node:node /app/apps/web/.output /app/.output
COPY --from=build --chown=node:node /app/apps/web/dist/cli/create-admin.mjs /app/create-admin.mjs
COPY --from=build --chown=node:node /app/apps/web/drizzle /app/migrations

USER node
EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", ".output/server/index.mjs"]
