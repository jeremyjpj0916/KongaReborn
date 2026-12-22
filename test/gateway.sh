#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Dedicated, disposable databases and gateways. Never run mutation tests against a supplied URL.
name="kr-test-$$-$RANDOM"
network="$name-network"
certs=$(mktemp -d)
cleanup() {
  rm -rf "$certs"
  docker rm -fv "$name" "$name-db" "$name-init" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
common=(-e KONG_ADMIN_LISTEN=0.0.0.0:8001 -e KONG_NGINX_WORKER_PROCESSES=1 -e KONG_ANONYMOUS_REPORTS=off)
run_gateway() {
  local image="$1" mode="$2" url volumes
  echo "Testing $image ($mode)"
  if [ "$mode" != off ]; then
    docker network create "$network" >/dev/null
    # Mount over the image's VOLUME so even an interrupted run has no persistent data.
    docker run -d --name "$name-db" --network "$network" \
      --mount type=tmpfs,destination=/var/lib/postgresql/data \
      -e POSTGRES_USER=kong -e POSTGRES_PASSWORD=disposable postgres:16-alpine >/dev/null
    volumes=$(docker inspect -f '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}{{end}}{{end}}' "$name-db")
    if [ -n "$volumes" ]; then
      echo "Unexpected persistent volume on disposable PostgreSQL container" >&2
      exit 1
    fi
    for _ in {1..60}; do
      if docker exec "$name-db" pg_isready -h 127.0.0.1 -U kong >/dev/null; then break; fi
      sleep 1
    done
    db=(--network "$network" -e KONG_DATABASE=postgres -e KONG_PG_HOST="$name-db" -e KONG_PG_PASSWORD=disposable)
    docker run --rm --name "$name-init" "${db[@]}" -e KONG_ANONYMOUS_REPORTS=off "$image" kong migrations bootstrap >/dev/null
    if [ "$mode" = hybrid ]; then
      db+=(-e KONG_ROLE=control_plane -e KONG_CLUSTER_CERT=/tmp/cluster.crt -e KONG_CLUSTER_CERT_KEY=/tmp/cluster.key)
    fi
    docker create --name "$name" -p 127.0.0.1::8001 "${common[@]}" "${db[@]}" "$image" >/dev/null
    if [ "$mode" = hybrid ]; then
      openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 -subj /CN=kong_clustering \
        -keyout "$certs/cluster.key" -out "$certs/cluster.crt" 2>/dev/null
      chmod 644 "$certs/cluster.key"
      docker cp "$certs/cluster.key" "$name:/tmp/cluster.key"
      docker cp "$certs/cluster.crt" "$name:/tmp/cluster.crt"
    fi
  else
    docker create --name "$name" -p 127.0.0.1::8001 "${common[@]}" -e KONG_DATABASE=off -e KONG_DECLARATIVE_CONFIG=/tmp/gateway.yml "$image" >/dev/null
    docker cp test/fixture.yml "$name:/tmp/gateway.yml"
  fi
  docker start "$name" >/dev/null
  url="http://$(docker port "$name" 8001 | head -1)"
  for _ in {1..60}; do
    if curl -sf "$url/status" >/dev/null; then
      node test/live.js "$url" "$mode"
      if [ "$image" = kong:3.9.5 ] && [ "$mode" = postgres ]; then
        DISPOSABLE_GATEWAY="$url" npm run test:ui -- --grep-invert "capture the storefront gallery"
        if [ -n "${GALLERY_DIR:-}" ]; then
          DISPOSABLE_GATEWAY="$url" npm run test:ui -- test/gallery.spec.js --workers=1
        fi
      elif [ "$mode" != off ]; then
        DISPOSABLE_GATEWAY="$url" npm run test:ui -- test/ui.spec.js test/schema-matrix.spec.js
      else
        DISPOSABLE_GATEWAY="$url" npm run test:ui -- test/schema-matrix.spec.js
      fi
      docker rm -fv "$name" >/dev/null
      if [ "$mode" != off ]; then
        docker rm -fv "$name-db" >/dev/null
        docker network rm "$network" >/dev/null
      fi
      return
    fi
    sleep 1
  done
  echo "Timed out waiting for $image ($mode)" >&2
  exit 1
}
if [ "$#" -gt 0 ]; then run_gateway "$1" "${2:-off}"; exit; fi
run_gateway kong:3.9.5 postgres
run_gateway kong:3.9.5 hybrid
# Kong Enterprise 3.15 and later refuse every write without a license.
for version in 3.10.0.23 3.14.0.21; do
  run_gateway "kong/kong-gateway:$version" postgres
done
for version in 3.10.0.23 3.14.0.21 3.15.0.11 3.16.0.5; do
  run_gateway "kong/kong-gateway:$version" off
done
