# Zeitify: one image with the Go API and the built React frontend.
#   docker build -t zeitify .
#   docker run -d -p 8080:8080 -v zeitify-data:/data zeitify

# Multi-platform builds (docker buildx --platform linux/amd64,linux/arm64): the build stages run
# on the build machine's platform; Go cross-compiles for the target, so nothing is emulated.

# --- frontend (platform-independent output) ---
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS web
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# --- backend (pure Go SQLite driver, so no cgo and a static binary) ---
FROM --platform=$BUILDPLATFORM golang:1.26-bookworm AS api
ARG TARGETOS TARGETARCH
WORKDIR /src/backend
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
RUN go test ./... \
 && CGO_ENABLED=0 GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH} go build -trimpath -ldflags="-s -w" -o /out/zeitify . \
 && mkdir -p /out/data

# --- runtime ---
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=api /out/zeitify /app/zeitify
COPY --from=web /src/frontend/dist /app/web
# Owned by the nonroot user (65532) so a fresh named volume mounted here is writable.
COPY --from=api --chown=65532:65532 /out/data /data
VOLUME /data
EXPOSE 8080
ENTRYPOINT ["/app/zeitify", "-addr", ":8080", "-db", "/data/zeitify.db", "-static", "/app/web"]
