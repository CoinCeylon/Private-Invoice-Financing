# syntax=docker/dockerfile:1
# API image. Build from the repository root, because the API needs packages/shared:
#   docker build -f apps/api/Dockerfile -t invoice-veil-api .
# Runs the database migrations, then the API on port 4000. Needs DATABASE_URL and EXTRACTION_URL;
# CHAIN_MODE defaults to fake (docs/interfaces.md § 9). Never bake .env values or seed phrases into the image.

# Same Node.js as the dev container (.devcontainer/Dockerfile). Prisma's migration engine needs OpenSSL.
FROM node:22.23.5-bookworm-slim AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl \
 && rm -rf /var/lib/apt/lists/*

# Midnight contract: compiles the minimum-value Compact contract into the proving keys and generated code that
# packages/proof-verifier imports (its git-ignored managed/ folder). Pins match .devcontainer/Dockerfile.
# This stage only reruns when the contract source changes.
FROM base AS midnight
ARG COMPACT_VERSION=0.36.1
ARG COMPACT_CLI_VERSION=0.5.1
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates unzip xz-utils \
 && rm -rf /var/lib/apt/lists/*
ENV PATH="/root/.local/bin:${PATH}"
RUN curl --proto '=https' --tlsv1.2 -LsSf \
        "https://github.com/midnightntwrk/compact/releases/download/compact-v${COMPACT_CLI_VERSION}/compact-installer.sh" | sh \
 && compact update "${COMPACT_VERSION}" \
 && compact compile --version
WORKDIR /midnight
COPY contracts/midnight/src contracts/midnight/src
RUN compact compile contracts/midnight/src/minimum-value.compact managed/minimum-value

FROM base AS build
ARG COMPACT_VERSION=0.36.1
ARG COMPACT_CLI_VERSION=0.5.1
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates bash xz-utils unzip \
 && rm -rf /var/lib/apt/lists/*
ENV PATH="/root/.local/bin:${PATH}"
RUN curl --proto '=https' --tlsv1.2 -LsSf \
    "https://github.com/midnightntwrk/compact/releases/download/compact-v${COMPACT_CLI_VERSION}/compact-installer.sh" -o /tmp/compact-installer.sh \
 && sh /tmp/compact-installer.sh && compact update "${COMPACT_VERSION}"
# pnpm comes from Corepack, at the version in the root package.json ("packageManager").
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app

# Dependencies first, so source edits do not reinstall them.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/cardano-registry/package.json packages/cardano-registry/
COPY packages/proof-verifier/package.json packages/proof-verifier/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter "api..."

COPY packages/shared packages/shared
COPY packages/cardano-registry packages/cardano-registry
COPY packages/proof-verifier packages/proof-verifier
COPY contracts/cardano/plutus.json contracts/cardano/plutus.json
COPY --from=midnight /midnight/managed packages/proof-verifier/managed
COPY apps/api apps/api
# prisma.config.ts asks for DATABASE_URL, but generating the client never connects to it.
RUN pnpm --filter @invoice-veil/shared build \
 && pnpm --filter @invoice-veil/cardano-registry build \
 && pnpm --filter @invoice-veil/proof-verifier compile \
 && pnpm --filter @invoice-veil/proof-verifier build \
 && DATABASE_URL=postgresql://build:build@localhost:5432/build pnpm --filter api db:generate \
 && pnpm --filter api build

FROM base
ENV NODE_ENV=production PORT=4000
WORKDIR /app
# node_modules keeps the Prisma CLI for `migrate deploy` at start.
COPY --from=build --chown=node:node /app /app
USER node
WORKDIR /app/apps/api
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:4000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && exec node dist/index.js"]
