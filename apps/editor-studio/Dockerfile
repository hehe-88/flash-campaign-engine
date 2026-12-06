FROM node:22-alpine AS builder
WORKDIR /app

RUN npm config set registry https://registry.npmmirror.com \
  && npm install -g pnpm@10.7.1 \
  && pnpm config set registry https://registry.npmmirror.com

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/schema-protocol/package.json ./packages/schema-protocol/
COPY packages/ui-materials/package.json ./packages/ui-materials/
COPY apps/editor-studio/package.json ./apps/editor-studio/

RUN pnpm install --frozen-lockfile --filter @flash/editor-studio...

COPY packages ./packages
COPY examples ./examples
COPY apps/editor-studio ./apps/editor-studio

ARG VITE_API_BASE=https://api.example.com/api
ARG VITE_PREVIEW_SANDBOX_ORIGIN=https://preview-sandbox.example.com
ENV VITE_API_BASE=$VITE_API_BASE
ENV VITE_PREVIEW_SANDBOX_ORIGIN=$VITE_PREVIEW_SANDBOX_ORIGIN

RUN pnpm --filter @flash/editor-studio build

FROM nginx:1.27-alpine
COPY --from=builder /app/apps/editor-studio/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
