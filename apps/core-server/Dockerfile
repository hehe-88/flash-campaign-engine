FROM node:22-alpine
WORKDIR /app

RUN apk add --no-cache openssl && corepack enable && corepack prepare pnpm@10.7.1 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/schema-protocol/package.json ./packages/schema-protocol/
COPY packages/ui-materials/package.json ./packages/ui-materials/
COPY apps/sandbox-runner/package.json ./apps/sandbox-runner/
COPY apps/core-server/package.json ./apps/core-server/

RUN pnpm install --frozen-lockfile --filter @flash/core-server...

COPY packages ./packages
COPY apps/sandbox-runner ./apps/sandbox-runner
COPY apps/core-server ./apps/core-server

RUN pnpm --filter @flash/core-server exec prisma generate

ENV NODE_ENV=production
ENV STORAGE_MODE=cloud
ENV EXECUTION_MODE=queue
ENV AUTH_MODE=jwt
EXPOSE 4000
CMD ["pnpm", "--filter", "@flash/core-server", "start"]
