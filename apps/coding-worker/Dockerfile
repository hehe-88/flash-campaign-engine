FROM node:22-alpine
WORKDIR /app

RUN apk add --no-cache openssl && corepack enable && corepack prepare pnpm@10.7.1 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/schema-protocol/package.json ./packages/schema-protocol/
COPY packages/ui-materials/package.json ./packages/ui-materials/
COPY apps/sandbox-runner/package.json ./apps/sandbox-runner/
COPY apps/core-server/package.json ./apps/core-server/
COPY apps/coding-worker/package.json ./apps/coding-worker/

RUN pnpm install --frozen-lockfile --filter @flash/coding-worker...

COPY packages ./packages
COPY apps/sandbox-runner ./apps/sandbox-runner
COPY apps/core-server ./apps/core-server
COPY apps/coding-worker ./apps/coding-worker

RUN pnpm --filter @flash/core-server exec prisma generate

ENV NODE_ENV=production
ENV STORAGE_MODE=cloud
ENV SANDBOX_MODE=docker
CMD ["pnpm", "--filter", "@flash/coding-worker", "start"]
