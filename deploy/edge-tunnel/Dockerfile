# syntax=docker/dockerfile:1.7
FROM golang:1.27.5-bookworm AS build
WORKDIR /src

COPY go.mod go.sum ./
COPY cmd/edge-tunnel ./cmd/edge-tunnel
COPY libs/edgetunnel ./libs/edgetunnel
COPY libs/edgepop ./libs/edgepop
COPY libs/edgelifeline ./libs/edgelifeline
COPY libs/uuidv7 ./libs/uuidv7
COPY libs/observability ./libs/observability

RUN GOWORK=off CGO_ENABLED=0 GOOS=linux go build -trimpath -buildvcs=false -ldflags="-s -w" -o /out/edge-tunnel ./cmd/edge-tunnel

FROM gcr.io/distroless/static-debian12
WORKDIR /
COPY --from=build /out/edge-tunnel /edge-tunnel
ENTRYPOINT ["/edge-tunnel"]
