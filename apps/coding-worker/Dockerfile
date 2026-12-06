FROM node:22-alpine
WORKDIR /app

RUN sed -i 's/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g' /etc/apk/repositories \
  && apk add --no-cache openssl \
  && npm config set registry https://registry.npmmirror.com \
  && npm install -g pnpm@10.7.1 \
  && pnpm config set registry https://registry.npmmirror.com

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

RUN PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma \
  pnpm --filter @flash/core-server exec prisma generate \
  || pnpm --filter @flash/core-server exec prisma generate

ENV NODE_ENV=production
ENV STORAGE_MODE=cloud
ENV SANDBOX_MODE=docker
CMD ["pnpm", "--filter", "@flash/coding-worker", "start"]
