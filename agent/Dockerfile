# syntax=docker/dockerfile:1.7
# Hirz agent (ADR 0024): static Go binary on distroless, non-root, no capabilities needed.
# Base images pinned by digest (PLAN §5.3); Renovate keeps them fresh.
ARG BUILD_IMAGE=golang:1.24-bookworm@sha256:1a6d4452c65dea36aac2e2d606b01b4a029ec90cc1ae53890540ce6173ea77ac
ARG RUNTIME_IMAGE=gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5

FROM --platform=$BUILDPLATFORM ${BUILD_IMAGE} AS build
ARG TARGETOS TARGETARCH VERSION=0.1.0
WORKDIR /src
COPY go.mod ./
COPY . .
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath \
      -ldflags "-s -w -X github.com/mohammed-w-mosabeh/hirz/agent/internal/agent.Version=${VERSION}" \
      -o /out/hirz-agent ./cmd/hirz-agent

FROM ${RUNTIME_IMAGE}
COPY --from=build /out/hirz-agent /usr/local/bin/hirz-agent
ENV HIRZ_AGENT_STATE=/var/lib/hirz-agent/agent.json
VOLUME /var/lib/hirz-agent
USER nonroot:nonroot
ENTRYPOINT ["/usr/local/bin/hirz-agent"]
CMD ["run"]
