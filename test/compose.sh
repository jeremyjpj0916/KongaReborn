#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Ignore local settings and use a separate network, image and loopback port per run.
project="kr-smoke-$$-$RANDOM"
KONGA_PASSWORD=$(node -p 'crypto.randomUUID()')
export KONGA_PASSWORD KONGA_TRUST_PROXY='' KONG_ADMIN_TOKEN='' KONG_WORKSPACE=''
unset KONG_ADMIN_AUTH_TYPE KONG_ADMIN_API_KEY KONG_ADMIN_USERNAME KONG_ADMIN_PASSWORD
unset KONG_ADMIN_JWT_KEY KONG_ADMIN_JWT_ALGORITHM KONG_ADMIN_JWT_SECRET KONG_ADMIN_JWT_SECRET_FILE KONG_ADMIN_AUTHORIZATION
export KONG_ADMIN_URL=http://west:8001
compose() {
  docker compose --env-file /dev/null -p "$project" -f compose.yaml -f test/compose.yaml "$@"
}
cleanup() {
  compose down --volumes --timeout 5
  # Some Compose versions remove every tag of the image with --rmi local,
  # including the one kept for the release job. Remove only this run's tag.
  docker image rm "$project-console" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

probe() {
  local address
  address=$(compose port console 1337)
  echo "Checking console with gateway $1"
  node --input-type=module - "$address" "$1" <<'NODE'
import assert from 'node:assert/strict'

const [address, expected] = process.argv.slice(2)
assert.match(address, /^127\.0\.0\.1:\d+$/)
const origin = 'http://' + address
const authorization = 'Basic ' + Buffer.from('admin:' + process.env.KONGA_PASSWORD).toString('base64')
async function get(path, statuses = [200]) {
  const response = await fetch(origin + path, {
    headers: { authorization },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  })
  assert.ok(statuses.includes(response.status), 'GET ' + path + ' returned ' + response.status)
  return response
}

const challenge = await fetch(origin, { redirect: 'error', signal: AbortSignal.timeout(5000) })
assert.equal(challenge.status, 401)
assert.match(challenge.headers.get('www-authenticate'), /^Basic /i)
const root = await get('/')
assert.match(root.headers.get('content-type'), /^text\/html/)
assert.equal(root.headers.get('cache-control'), 'no-store')
const html = await root.text()
assert.ok(html.includes('id="app"'), 'Missing application root')
const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(js|css))"/g)]
for (const extension of ['js', 'css']) {
  assert.ok(assets.some(([, , type]) => type === extension), 'Missing bundled ' + extension)
}
for (const [, path, type] of assets) {
  const asset = await get(path)
  assert.match(asset.headers.get('content-type'), type === 'js' ? /javascript/ : /^text\/css/)
  assert.match(asset.headers.get('cache-control'), /^private, .*immutable$/)
  assert.ok((await asset.text()).trim(), 'Empty asset ' + path)
}

const { user, nodes } = await (await get('/api/nodes')).json()
assert.equal(user.username, 'admin')
assert.equal(nodes.length, 1)
const { id } = nodes[0]
assert.ok(typeof id === 'string' && id.length > 0, 'Expected a node ID')
const api = '/api/' + encodeURIComponent(id) + '/'
if (expected === 'unavailable') {
  // Status bypasses the info cache. West is still running and must never be substituted.
  const error = await (await get(api + 'status', [502, 504])).json()
  assert.match(error.message, /Kong/)
} else {
  const info = await (await get(api + 'info')).json()
  assert.equal(info.hostname, expected)
  assert.equal(info.database, 'off')
  const status = await (await get(api + 'status')).json()
  assert.ok(status.server.total_requests >= 0)
  const { data } = await (await get(api + 'services')).json()
  assert.ok(data.some(service => service.name === 'inventory'))
}
NODE
}

compose up -d --build --wait --wait-timeout 90
compose exec -T console test ! -d node_modules/vite
probe west

export KONG_ADMIN_URL=http://east:8001
compose up -d --no-build --force-recreate --no-deps --wait --wait-timeout 60 console
probe east

compose stop east
probe unavailable

# Keep the exact smoke-tested image for the release job when requested.
if [[ -n ${1:-} ]]; then
  docker image tag "$(compose images -q console)" "$1"
fi
