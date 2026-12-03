# Сборка сервера Quick Sync.
FROM golang:1.27-alpine AS build

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -o /out/quicksync ./cmd/quicksync

FROM alpine:3.20

WORKDIR /app
COPY --from=build /out/quicksync /app/quicksync
RUN chmod 755 /app/quicksync

# Конфиг и данные монтируются снаружи:
#   -v /srv/quicksync:/app
ENTRYPOINT ["/app/quicksync"]
CMD ["-cfg", "config.yaml"]
