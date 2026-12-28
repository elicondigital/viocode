FROM node:22-bookworm-slim AS build

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ git \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json vitest.config.ts ./
COPY packages ./packages
COPY apps ./apps
COPY guardrails.example.yaml ./
RUN npm ci
RUN npm run build -w @viocode/core && npm run build -w @viocode/db && npm run build -w @viocode/server && npm run build -w @viocode/web
RUN npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends git \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production
ENV VIOCODE_HOST=0.0.0.0
ENV VIOCODE_PORT=8787
ENV VIOCODE_DATA_DIR=/data

COPY --from=build /app /app
EXPOSE 8787
VOLUME ["/data"]
CMD ["node", "apps/server/dist/index.js"]
