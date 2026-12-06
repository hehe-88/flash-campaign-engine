FROM node:22-alpine AS builder
WORKDIR /app

RUN npm config set registry https://registry.npmmirror.com \
  && npm install -g pnpm@10.7.1 \
  && pnpm config set registry https://registry.npmmirror.com

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/schema-protocol/package.json ./packages/schema-protocol/
COPY packages/ui-materials/package.json ./packages/ui-materials/
COPY apps/preview-runtime/package.json ./apps/preview-runtime/

RUN pnpm install --frozen-lockfile --filter @flash/preview-runtime...

COPY packages ./packages
COPY apps/preview-runtime ./apps/preview-runtime

RUN pnpm --filter @flash/preview-runtime build

FROM nginx:1.27-alpine
COPY apps/preview-runtime/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/preview-runtime/dist /usr/share/nginx/html
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
