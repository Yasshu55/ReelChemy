# The media worker, for Modal. modal_app.py builds it from the workspace root
# and sends only what the .dockerignore in this folder names.

FROM node:22.24.0-bookworm-slim AS build
WORKDIR /app
RUN npm install --global pnpm@10.34.10
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/edl/package.json packages/edl/
COPY packages/remotion/package.json packages/remotion/
COPY workers/media-worker/package.json workers/media-worker/
RUN pnpm install --frozen-lockfile --filter "@reelchemy/media-worker..."
COPY packages packages
COPY workers workers
# Bundled now, so no export waits for it. Then only what runs is kept.
RUN node workers/media-worker/scripts/bundle.mjs
RUN rm -rf node_modules packages/edl/node_modules packages/remotion/node_modules workers/media-worker/node_modules
RUN pnpm install --prod --frozen-lockfile --filter "@reelchemy/media-worker..."
RUN rm -rf apps workers/media-worker/scripts/bundle.mjs

FROM node:22.24.0-bookworm-slim
ENV NODE_ENV=production
# What Chrome Headless Shell needs, and fonts for every script of the captions.
# https://www.remotion.dev/docs/docker
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates ffmpeg fontconfig \
    fonts-inter fonts-noto-core fonts-noto-color-emoji \
    libnss3 libdbus-1-3 libatk1.0-0 libgbm-dev libasound2 libxrandr2 \
    libxkbcommon-dev libxfixes3 libxcomposite1 libxdamage1 \
    libatk-bridge2.0-0 libpango-1.0-0 libcairo2 libcups2 \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app /app
# Chrome Headless Shell in the version that this Remotion was made for.
RUN node workers/media-worker/scripts/install-browser.mjs
CMD ["node", "workers/media-worker/src/run-job.mjs"]
