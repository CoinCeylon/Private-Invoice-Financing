# syntax=docker/dockerfile:1
# Web image: the built app served by Caddy, with /api/... proxied to the API (as the Vite dev server does).
# Build from the repository root, because the web app needs packages/shared:
#   docker build -f apps/web/Dockerfile -t invoice-veil-web .
# API_UPSTREAM (default api:4000) is where /api goes. VITE_INVOICE_API is fixed at build time: http uses the
# API for every screen, mock builds the mock-data demo.

# Same Node.js as the dev container (.devcontainer/Dockerfile).
FROM node:22.23.5-bookworm-slim AS build
# pnpm comes from Corepack, at the version in the root package.json ("packageManager").
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter "web..."

COPY packages/shared packages/shared
COPY apps/web apps/web
ARG VITE_INVOICE_API=http
ENV VITE_INVOICE_API=${VITE_INVOICE_API}
RUN pnpm --filter @invoice-veil/shared build && pnpm --filter web build

FROM caddy:2.10-alpine
ENV API_UPSTREAM=api:4000
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv
EXPOSE 80
