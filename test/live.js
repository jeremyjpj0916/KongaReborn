import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { collections, identity, schemas } from '../api/entities.js'
import { buildServer } from '../api/server.js'
import { snapshot, restore, plan } from '../api/services/SnapshotsService.js'
import { unsupportedFields } from '../web/schema.js'
import { certificates } from './live-certificates.js'

const [url, mode] = process.argv.slice(2)
const password = crypto.randomUUID()
const app = buildServer({ KONG_ADMIN_URL: url, KONGA_PASSWORD: password }, { serveUI: false })
const headers = {
  authorization: 'Basic ' + Buffer.from('admin:' + password).toString('base64'),
  'x-konga-request': '1',
}

async function request(url, method = 'GET', payload, status = 200) {
  const res = await app.inject({ url, method, payload, headers })
  // Kong errors can echo submitted credentials and PEM material.
  assert.equal(res.statusCode, status, method + ' ' + url)
  const result = res.body ? res.json() : null
  if (method === 'POST' && status === 201) {
    assert.ok(
      typeof result?.id === 'string' && identity.test(result.id),
      'Missing or invalid UUID for ' + url,
    )
    if (payload.id) assert.equal(result.id, payload.id, 'Restored UUID for ' + url)
  }
  return result
}

try {
  const { nodes, revision } = await request('/api/nodes')
  assert.equal(nodes.length, 1)
  headers['x-konga-revision'] = revision
  const node = nodes[0]
  assert.ok(typeof node.id === 'string' && node.id.length > 0)
  const call = (path, ...args) => request(`/api/${encodeURIComponent(node.id)}/${path}`, ...args)
  const info = await call('info')
  console.log('Gateway', info.version, info.edition, info.database)
  assert.equal(info.database, mode === 'off' ? 'off' : 'postgres')
  assert.equal(info.role, mode === 'hybrid' ? 'control_plane' : 'traditional')
  assert.equal(info.readOnly, mode === 'off')
  assert.ok(info.plugins.includes('key-auth'))
  assert.ok((await call('status')).server.total_requests >= 0)
  await checkCollections(call)
  const plugins = ['key-auth', 'acl', 'request-transformer', 'rate-limiting']
  for (const name of [...Object.keys(schemas), ...plugins.map((plugin) => 'plugins/' + plugin)]) {
    if (info.edition === 'community' && name === 'mtls-auth') continue
    const schema = await call('schemas/' + name)
    assert.ok(schema.fields.length > 0)
    const unsupported = unsupportedFields(schema)
    assert.deepEqual(
      unsupported,
      [],
      `Kong ${info.version} ${name} unsupported fields: ${unsupported.join(', ')}`,
    )
  }
  if (mode !== 'off') {
    await checkWrites(call, node, info)
    await checkCollections(call)
  } else {
    await checkPages(call)
    const upstream = (await call('upstreams')).data[0]
    assert.equal((await call('upstreams/' + upstream.id + '/health')).data[0].target, '192.0.2.1:8000')
    assert.equal((await call('upstreams/' + upstream.id + '/targets')).data.length, 1)
    await call('services', 'POST', { name: 'blocked' }, 403)
  }
} finally {
  await app.close()
}

async function checkCollections(call) {
  for (const name of Object.keys(collections)) {
    const { data } = await call(name)
    assert.ok(Array.isArray(data))
    if (mode !== 'off') assert.equal(data.length, 0, 'Expected empty ' + name)
  }
}

async function checkPages(call) {
  const first = await call('services?size=1')
  assert.ok(first.offset)
  const second = await call('services?size=1&offset=' + encodeURIComponent(first.offset))
  assert.deepEqual([first.data[0].name, second.data[0].name].sort(), ['checkout', 'inventory'])
}

async function onlyRow(call, path, id) {
  const { data } = await call(path)
  assert.equal(data.length, 1, path)
  assert.equal(data[0].id, id, path)
  return data[0]
}

async function checkHealth(call, upstream, target) {
  // Balancer updates propagate asynchronously. Wait for reads, never retry a write.
  async function waitFor(expected) {
    const deadline = Date.now() + 10000
    let health
    do {
      const { data } = await call(`upstreams/${upstream}/health`)
      if (!data.length) {
        await delay(100)
        continue
      }
      assert.equal(data.length, 1)
      const [row] = data
      assert.equal(row.id, target)
      assert.equal(row.target, '192.0.2.1:8000')
      health = row.health
      if (health === expected) return
      await delay(100)
    } while (Date.now() < deadline)
    assert.equal(health, expected, 'Timed out waiting for target health')
  }

  await waitFor('HEALTHY')
  for (const action of ['unhealthy', 'healthy']) {
    await call(`upstreams/${upstream}/targets/${target}/${action}`, 'PUT', undefined, 204)
    await waitFor(action.toUpperCase())
  }
}

async function checkCredentials(call, consumer) {
  const entries = []
  for (const [kind, body, fields] of [
    ['key-auth', {}, ['key']],
    ['basic-auth', { username: 'basic-demo', password: crypto.randomUUID() }, ['password']],
    ['hmac-auth', { username: 'hmac-demo' }, ['secret']],
    ['jwt', {}, ['key', 'secret']],
    [
      'oauth2',
      { name: 'demo-app', redirect_uris: ['https://example.org/callback'] },
      ['client_id', 'client_secret'],
    ],
    ['acls', { group: 'readers' }, []],
  ]) {
    const path = `consumers/${consumer}/${kind}`
    const created = await call(path, 'POST', body, 201)
    const row = await onlyRow(call, path, created.id)
    assert.equal(row.consumer.id, consumer, kind)
    for (const field of fields) {
      assert.ok(typeof created[field] === 'string' && created[field].length > 0, kind + ' ' + field)
      assert.ok(row[field] === created[field], kind + ' persisted ' + field)
    }
    if (kind === 'oauth2') {
      await call(path + '/' + row.id, 'PATCH', { name: 'renamed-app' })
      const updated = await onlyRow(call, path, row.id)
      assert.equal(updated.name, 'renamed-app')
      assert.deepEqual(updated.redirect_uris, body.redirect_uris)
      assert.ok(updated.client_secret === row.client_secret, 'OAuth secret changed on rename')
    }
    if (kind === 'acls') {
      assert.equal(row.group, 'readers')
      await call(path + '/' + row.id, 'PATCH', { group: 'inventory' })
      assert.equal((await onlyRow(call, path, row.id)).group, 'inventory')
    }
    entries.push({ path, id: created.id, excluded: fields.map((field) => created[field]) })
  }
  return entries
}

async function checkWrites(call, node, { version, role }) {
  const created = []
  async function create(path, body) {
    const { id } = await call(path, 'POST', body, 201)
    created.push(path + '/' + id)
    return id
  }
  const remove = (path) => call(path, 'DELETE', undefined, 204)
  const host = 'inventory.example.org'
  const tls = certificates(host)
  const ca = await create('ca_certificates', { cert: tls.ca })
  const certificate = await create('certificates', { cert: tls.cert, key: tls.key })
  const sni = await create('snis', { name: host, certificate: { id: certificate } })
  const vault = await create('vaults', {
    name: 'env',
    prefix: 'inventory-env',
    config: { prefix: 'INVENTORY_' },
  })
  const set = await create('key-sets', { name: 'inventory-keys' })
  const key = await create('keys', {
    kid: 'inventory-signing',
    set: { id: set },
    pem: { public_key: tls.publicKey },
  })

  const upstream = await create('upstreams', {
    name: 'checkout.example.org',
    // Enable manual health transitions without scheduling probes to the test IP.
    healthchecks: { passive: { unhealthy: { http_failures: 1 } } },
  })
  const targets = `upstreams/${upstream}/targets`
  const target = await create(targets, { target: '192.0.2.1:8000' })
  // A hybrid control plane proxies no traffic, so it reports no target health.
  if (role === 'control_plane')
    assert.equal((await onlyRow(call, `upstreams/${upstream}/health`, target)).health, undefined)
  else await checkHealth(call, upstream, target)
  assert.equal((await call(targets + '/' + target, 'PATCH', { weight: 22 })).weight, 22)

  const service = await create('services', {
    name: 'inventory',
    host,
    protocol: 'https',
    port: 443,
    tags: ['internal'],
    client_certificate: { id: certificate },
    ca_certificates: [ca],
    tls_verify: true,
  })
  const second = await create('services', { name: 'checkout', host: 'checkout.example.org' })
  assert.equal((await call('services/' + service, 'PATCH', { retries: 3 })).retries, 3)
  assert.equal((await call('services?tags=internal')).data[0].id, service)
  await checkPages(call)

  const routes = `services/${service}/routes`
  const route = await create(routes, { name: 'inventory-api', paths: ['/inventory'] })
  await call(routes + '/' + route, 'PATCH', { strip_path: false })
  assert.equal((await onlyRow(call, routes, route)).strip_path, false)
  const plugins = `services/${service}/plugins`
  const auth = await create(plugins, { name: 'key-auth', config: { key_names: ['x-inventory-key'] } })
  await call(plugins + '/' + auth, 'PATCH', { config: { hide_credentials: true } })
  const { config } = await onlyRow(call, plugins, auth)
  assert.equal(config.hide_credentials, true)
  assert.deepEqual(config.key_names, ['x-inventory-key'])

  const routePlugins = `routes/${route}/plugins`
  const acl = await create(routePlugins, { name: 'acl', config: { allow: ['inventory'] } })
  await call(routePlugins + '/' + acl, 'PATCH', { config: { hide_groups_header: true } })
  assert.deepEqual((await onlyRow(call, routePlugins, acl)).config.allow, ['inventory'])
  const consumer = await create('consumers', { username: 'demo' })
  const credentials = await checkCredentials(call, consumer)
  const transforms = `consumers/${consumer}/plugins`
  const transform = await create(transforms, {
    name: 'request-transformer',
    config: { add: { headers: ['X-Source:old'], querystring: ['view:summary'] } },
  })
  // A second editor changes a sibling after the first editor loaded the plugin.
  const path = transforms + '/' + transform
  await call(path, 'PATCH', { config: { add: { querystring: ['view:full'] } } })
  await call(path, 'PATCH', { config: { add: { headers: ['X-Source:inventory'] } } })
  const { add } = (await onlyRow(call, transforms, transform)).config
  assert.deepEqual(add.headers, ['X-Source:inventory'])
  assert.deepEqual(add.querystring, ['view:full'])

  function checkSnapshot({ data }) {
    function row(collection, id) {
      const entity = data[collection].find((item) => item.id === id)
      assert.ok(entity, 'Missing ' + collection + '/' + id)
      return entity
    }
    assert.ok(row('ca_certificates', ca).cert === tls.ca, 'CA certificate')
    const leaf = row('certificates', certificate)
    assert.ok(leaf.cert === tls.cert && leaf.key === tls.key, 'Certificate and private key')
    assert.equal(row('snis', sni).name, host)
    assert.equal(row('snis', sni).certificate.id, certificate)
    const env = row('vaults', vault)
    assert.equal(env.name, 'env')
    assert.equal(env.prefix, 'inventory-env')
    assert.equal(env.config.prefix, 'INVENTORY_')
    assert.equal(row('key-sets', set).name, 'inventory-keys')
    const signing = row('keys', key)
    assert.equal(signing.set.id, set)
    assert.equal(signing.kid, 'inventory-signing')
    assert.ok(signing.pem.public_key === tls.publicKey, 'Public key')
    const pool = row('upstreams', upstream)
    assert.equal(pool.name, row('services', second).host)
    assert.equal(pool.healthchecks.passive.unhealthy.http_failures, 1)
    assert.equal(pool.targets.length, 1)
    const [restored] = pool.targets
    assert.equal(restored.id, target)
    assert.equal(restored.upstream.id, upstream)
    assert.equal(restored.target, '192.0.2.1:8000')
    assert.equal(restored.weight, 22)
    const inventory = row('services', service)
    assert.equal(inventory.host, host)
    assert.equal(inventory.retries, 3)
    assert.equal(inventory.client_certificate.id, certificate)
    assert.deepEqual(inventory.ca_certificates, [ca])
    assert.equal(inventory.tls_verify, true)
    assert.equal(row('routes', route).service.id, service)
    assert.equal(row('routes', route).strip_path, false)
    assert.equal(row('plugins', auth).service.id, service)
    assert.deepEqual(row('plugins', auth).config.key_names, ['x-inventory-key'])
    assert.equal(row('plugins', auth).config.hide_credentials, true)
    assert.equal(row('plugins', acl).route.id, route)
    assert.deepEqual(row('plugins', acl).config.allow, ['inventory'])
    assert.equal(row('plugins', acl).config.hide_groups_header, true)
    assert.equal(row('consumers', consumer).username, 'demo')
    assert.equal(row('plugins', transform).consumer.id, consumer)
    assert.deepEqual(row('plugins', transform).config.add, add)
  }

  const file = await snapshot(call, node, version)
  checkSnapshot(file)
  const serialized = JSON.stringify(file)
  for (const { path, id, excluded } of credentials) {
    for (const value of [id, ...excluded]) {
      assert.ok(!serialized.includes(JSON.stringify(value)), 'Snapshot must exclude ' + path)
    }
    await remove(path + '/' + id)
    assert.equal((await call(path)).data.length, 0, path)
  }
  const actions = plan(JSON.parse(serialized))
  assert.equal(actions.length, created.length)
  for (const path of created.toReversed()) await remove(path)

  await restore((path, method, body) => call(path, method, body, 201), actions)
  checkSnapshot(await snapshot(call, node, version))
  for (const { path } of credentials) assert.equal((await call(path)).data.length, 0, path)
  for (const [path, body] of actions.toReversed()) await remove(path + '/' + body.id)
}
