# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM oven/bun:1.4.4-slim AS builder
ARG TARGETARCH
WORKDIR /app

COPY package.json bun.lock ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/sdk/package.json packages/sdk/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
COPY packages/extension/package.json packages/extension/
COPY packages/ask-user-question/package.json packages/ask-user-question/
COPY packages/ask-user-question-renderer/package.json packages/ask-user-question-renderer/

RUN bun install --frozen-lockfile

COPY . .
RUN bun run build:protocol && bun run build:web && bun run build:server
RUN case "$TARGETARCH" in \
      amd64) BUN_TARGET="bun-linux-x64" ;; \
      arm64) BUN_TARGET="bun-linux-arm64" ;; \
      *) echo "Unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
    esac && \
    bun build packages/server/src/index.ts \
      --compile \
      --target="$BUN_TARGET" \
      --asset packages/web/dist \
      --outfile /out/piswitch

FROM gcr.io/distroless/base-debian12:nonroot

LABEL org.opencontainers.image.source="https://github.com/2017fighting/pi-switch"
LABEL org.opencontainers.image.description="PiSwitch server with embedded web client"

COPY --from=builder /out/piswitch /usr/local/bin/piswitch

ENV PISWITCH_HOST=0.0.0.0 \
    PISWITCH_PORT=7777

EXPOSE 7777

ENTRYPOINT ["/usr/local/bin/piswitch"]
