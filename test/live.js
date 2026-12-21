import { snapshot, restore, plan } from '../api/services/SnapshotsService.js'
import assert from 'node:assert/strict'
import { buildServer } from '../api/server.js'
import { collections, schemas } from '../api/entities.js'

const [url, mode] = process.argv.slice(2)
const password = crypto.randomUUID()
const app = buildServer({ KONG_ADMIN_URL: url, KONGA_PASSWORD: password }, { serveUI: false })
async function call(path, method = 'GET', payload, status = 200) {
  const res = await app.inject({
    url: '/api/0/' + path,
    method,
    payload,
    headers: {
      authorization: 'Basic ' + Buffer.from('admin:' + password).toString('base64'),
      'x-konga-request': '1',
    },
  })
  assert.equal(res.statusCode, status, method + ' ' + path + ' ' + res.body.slice(0, 280))
  return res.body ? res.json() : null
}
const info = await call('info')
console.log('Gateway', info.version, info.edition, info.database)
assert.equal(info.database, mode)
assert.equal(info.readOnly, mode === 'off')
assert.ok(info.plugins.includes('key-auth'))
assert.ok((await call('status')).server.total_requests >= 0)
for (const name of Object.keys(collections)) assert.ok(Array.isArray((await call(name)).data))
for (const name of [...Object.keys(schemas), 'plugins/key-auth', 'plugins/acl']) {
  if (info.edition === 'community' && name === 'mtls-auth') continue
  assert.ok((await call('schemas/' + name)).fields.length > 0)
}
if (mode === 'postgres') {
  const create = (path, data) => call(path, 'POST', data, 201)
  const remove = (path) => call(path, 'DELETE', undefined, 204)
  const service = await create('services', {
    name: 'inventory',
    host: 'inventory.example.org',
    tags: ['internal'],
  })
  const second = await create('services', { name: 'checkout', host: 'checkout.example.org' })
  const route = await create('routes', {
    paths: ['/inventory'],
    service: { id: service.id },
    name: 'inventory-api',
  })
  const plugin = await create('plugins', {
    name: 'key-auth',
    service: { id: service.id },
    config: { key_names: ['apikey'] },
  })
  const consumer = await create('consumers', { username: 'demo' })
  const base = 'consumers/' + consumer.id + '/key-auth'
  const credential = await create(base, {})
  assert.ok(credential.key)
  assert.equal((await call(base)).data.length, 1)
  const upstream = await create('upstreams', { name: 'checkout.example.org' })
  const targets = 'upstreams/' + upstream.id + '/targets'
  const target = await create(targets, { target: '192.0.2.1:8000' })
  assert.equal((await call(targets + '/' + target.id, 'PATCH', { weight: 22 })).weight, 22)
  assert.equal((await call('services/' + service.id, 'PATCH', { retries: 3 })).retries, 3)
  assert.equal((await call('services/' + service.id + '/routes')).data[0].id, route.id)
  assert.equal((await call('services/' + service.id + '/plugins')).data[0].id, plugin.id)
  const file = await snapshot(call, { name: 'test' }, info.version)
  const actions = plan(file)
  assert.equal(actions.length, 7)
  assert.equal(file.data.upstreams[0].targets.length, 1)
  await remove(base + '/' + credential.id)
  await remove('plugins/' + plugin.id)
  await remove('routes/' + route.id)
  await remove('consumers/' + consumer.id)
  await remove(targets + '/' + target.id)
  await remove('upstreams/' + upstream.id)
  assert.equal((await call('services?tags=internal')).data[0].id, service.id)
  await checkPages()
  await remove('services/' + service.id)
  await remove('services/' + second.id)
  await restore((path, method, body) => call(path, method, body, 201), actions)
  assert.equal((await call(targets)).data[0].weight, 22)
  for (const [path, body] of actions.reverse()) await remove(path + '/' + body.id)
} else {
  await checkPages()
  const upstream = (await call('upstreams')).data[0]
  assert.equal((await call('upstreams/' + upstream.id + '/health')).data[0].target, '192.0.2.1:8000')
  assert.equal((await call('upstreams/' + upstream.id + '/targets')).data.length, 1)
  await call('services', 'POST', { name: 'blocked' }, 403)
}
async function checkPages() {
  const first = await call('services?size=1')
  assert.ok(first.offset)
  const second = await call('services?size=1&offset=' + encodeURIComponent(first.offset))
  assert.deepEqual([first.data[0].name, second.data[0].name].sort(), ['checkout', 'inventory'])
}
await app.close()
