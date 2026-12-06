FROM node:22-alpine AS base
WORKDIR /app

# 安装 pnpm 并仅安装沙箱校验与打包所需的只读依赖
RUN npm config set registry https://registry.npmmirror.com \
  && npm install -g pnpm@10.7.1 \
  && pnpm config set registry https://registry.npmmirror.com

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/schema-protocol/package.json ./packages/schema-protocol/
COPY packages/ui-materials/package.json ./packages/ui-materials/
COPY apps/sandbox-runner/package.json ./apps/sandbox-runner/

RUN pnpm install --frozen-lockfile --filter @flash/sandbox-runner...

COPY packages/schema-protocol ./packages/schema-protocol
COPY packages/ui-materials ./packages/ui-materials
COPY apps/sandbox-runner ./apps/sandbox-runner

# 使用非 root 用户（UID 10001），配合 --read-only --network=none --tmpfs /tmp 运行
RUN addgroup -g 10001 sandbox && adduser -D -u 10001 -G sandbox sandbox \
  && chown -R sandbox:sandbox /app

USER 10001:10001
ENV NODE_ENV=production
ENTRYPOINT ["pnpm", "--filter", "@flash/sandbox-runner", "exec", "tsx", "src/cli.ts"]
