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
RUN node workers/media-worker/scripts/bundle.ts
RUN rm -rf node_modules packages/edl/node_modules packages/remotion/node_modules workers/media-worker/node_modules
RUN pnpm install --prod --frozen-lockfile --filter "@reelchemy/media-worker..."
RUN rm -rf apps workers/media-worker/scripts/bundle.ts

# Whisper, for projects that choose it. A second, very small FFmpeg that can only
# hand sound to whisper.cpp. It must be 9.1: before 9.0 the filter cuts words in
# pieces. Everything else keeps Debian's FFmpeg, so no other
# job changes with it.
FROM node:22.24.0-bookworm-slim AS whisper
ENV FFMPEG_VERSION=9.1 \
  FFMPEG_SHA256=1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433 \
  WHISPER_COMMIT=96ec4d9823e9d0211944172da35f9f29134af990 \
  MODEL=ggml-small-q8_0.bin \
  MODEL_REVISION=5359861c739e955e79d9a303bcbc70fb988958b1 \
  MODEL_SHA256=49c8fb02b65e6049d5fa6c04f81f53b867b5ec9540406812c643f177317f779f
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates cmake curl g++ git make nasm pkg-config xz-utils \
  && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /opt/whisper/models \
  && curl -fsSL --retry 3 -o "/opt/whisper/models/$MODEL" "https://huggingface.co/ggerganov/whisper.cpp/resolve/$MODEL_REVISION/$MODEL" \
  && echo "$MODEL_SHA256  /opt/whisper/models/$MODEL" | sha256sum -c -
# whisper.cpp 1.9.6. The commit is its own checksum. It is built for every kind
# of x86-64 processor and picks the right one when it starts, because Modal's
# machines differ. The one for AMX is left out: a sandbox can show AMX and still
# forbid it, and Whisper then dies with "Illegal instruction". OpenMP lets its
# threads sleep while they wait. Without it they spin, and take ten times as long
# as soon as something else needs the processor.
RUN git init -q /src/whisper && cd /src/whisper \
  && git fetch -q --depth 1 https://github.com/ggml-org/whisper.cpp "$WHISPER_COMMIT" \
  && git checkout -q FETCH_HEAD \
  && cmake -B build -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/opt/whisper -DCMAKE_INSTALL_LIBDIR=lib \
    -DCMAKE_INSTALL_RPATH=/opt/whisper/lib -DBUILD_SHARED_LIBS=ON -DGGML_NATIVE=OFF -DGGML_OPENMP=ON \
    -DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON -DGGML_BACKEND_DIR=/opt/whisper/lib \
    -DWHISPER_BUILD_EXAMPLES=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF \
  && cmake --build build -j "$(nproc)" \
  && cmake --install build --strip \
  && rm /opt/whisper/lib/libggml-cpu-sapphirerapids.so \
  && cp samples/jfk.wav /opt/whisper/sample.wav
RUN cd /src \
  && curl -fsSL --retry 3 -o ffmpeg.tar.xz "https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz" \
  && echo "$FFMPEG_SHA256  ffmpeg.tar.xz" | sha256sum -c - \
  && tar xf ffmpeg.tar.xz && cd "ffmpeg-$FFMPEG_VERSION" \
  && PKG_CONFIG_PATH=/opt/whisper/lib/pkgconfig ./configure --prefix=/opt/whisper --extra-ldflags=-Wl,-rpath,/opt/whisper/lib \
    --disable-everything --disable-autodetect --disable-doc --disable-network --disable-ffplay --disable-ffprobe \
    --enable-whisper --enable-protocol=file --enable-demuxer=pcm_s16le --enable-decoder=pcm_s16le \
    --enable-encoder=pcm_s16le --enable-muxer=null --enable-filter=whisper,asetnsamples,aresample,aformat,anull \
  && make -j "$(nproc)" ffmpeg && install -Ds ffmpeg /opt/whisper/bin/ffmpeg \
  && rm -rf /opt/whisper/include /opt/whisper/lib/cmake /opt/whisper/lib/pkgconfig

FROM node:22.24.0-bookworm-slim
ENV NODE_ENV=production
# What Chrome Headless Shell needs, and fonts for every script of the captions.
# https://www.remotion.dev/docs/docker
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates ffmpeg fontconfig libgomp1 \
    fonts-inter fonts-noto-core fonts-noto-color-emoji \
    libnss3 libdbus-1-3 libatk1.0-0 libgbm-dev libasound2 libxrandr2 \
    libxkbcommon-dev libxfixes3 libxcomposite1 libxdamage1 \
    libatk-bridge2.0-0 libpango-1.0-0 libcairo2 libcups2 \
  && rm -rf /var/lib/apt/lists/*
COPY --from=whisper /opt/whisper /opt/whisper
ENV WHISPER_FFMPEG_PATH=/opt/whisper/bin/ffmpeg WHISPER_MODEL=/opt/whisper/models/ggml-small-q8_0.bin
WORKDIR /app
COPY --from=build /app /app
# Chrome Headless Shell in the version that this Remotion was made for.
RUN node workers/media-worker/scripts/install-browser.ts
CMD ["node", "workers/media-worker/src/run-job.ts"]
