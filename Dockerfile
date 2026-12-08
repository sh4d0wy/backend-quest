# Self-host image: the whole pnpm workspace, so web/ finds ../content and ../judge as in dev.
FROM node:24-alpine
# docker-cli: the judge spawns `docker run` against the host daemon (socket mounted by docker-compose.yml).
RUN apk add --no-cache docker-cli && corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY web/package.json web/
COPY judge/package.json judge/
RUN pnpm install --frozen-lockfile
COPY . .
# The db client throws at import without a URL; postgres.js connects lazily, so a placeholder is enough to build.
RUN DATABASE_URL=postgres://build@localhost/build pnpm -F web build
WORKDIR /app/web
ENV NODE_ENV=production
EXPOSE 3000
# migrate and seed are idempotent and never delete progress (D9, D16), so every start syncs content.
CMD ["sh", "-c", "pnpm db:migrate && pnpm db:seed && pnpm start"]
