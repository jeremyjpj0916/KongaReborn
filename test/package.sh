#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:?Provide an output directory}"
mkdir -p "$out"
out=$(cd "$out" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
file=$(npm pack --ignore-scripts --silent --pack-destination "$work")
cp "$work/$file" "$out/konga-reborn.tgz"
# A fresh offline cache keeps this local check independent of published versions.
npm publish "$out/konga-reborn.tgz" --dry-run --offline --cache "$work/cache" --ignore-scripts --registry=https://npm.pkg.github.com --tag "$(node scripts/release.js)"
cd "$work"
printf '{"private":true}\n' > package.json
npm install --no-audit --no-fund --ignore-scripts "$out/konga-reborn.tgz"
node --input-type=module <<'NODE'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
const password = crypto.randomUUID()
const child = spawn('./node_modules/.bin/konga-reborn', [], {
  env: {PATH: process.env.PATH, PORT: '0', KONGA_PASSWORD: password},
  stdio: ['ignore','pipe','inherit'],
})
const finished = once(child,'exit')
const timeout = setTimeout(()=>child.kill('SIGKILL'),20000)
try {
  const lines = createInterface({ input:child.stdout })
  const [line] = await Promise.race([once(lines,'line'),finished.then(()=>{throw Error('CLI exited before startup')})])
  const base = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
  assert.ok(base)
  assert.equal((await fetch(base)).status,401)
  const headers = {authorization: 'Basic '+Buffer.from('admin:'+password).toString('base64')}
  const html=await fetch(base,{headers})
  assert.equal(html.status,200)
  const asset=(await html.text()).match(/src="(\/assets\/[^"]+\.js)"/)?.[1]
  assert.ok(asset)
  assert.equal((await fetch(base+asset,{headers})).status,200)
  assert.equal((await (await fetch(base+'/api/nodes',{headers})).json()).nodes.length,1)
  console.log('Installed CLI, authentication, API and built asset passed')
} finally {
  child.kill('SIGTERM')
  await finished
  clearTimeout(timeout)
}
NODE
