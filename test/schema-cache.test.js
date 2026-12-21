import test from 'node:test'
import assert from 'node:assert/strict'
import { KongService } from '../api/services/KongService.js'

const info = {
  version: '3.15.0.11',
  configuration: { database: 'postgres', router_flavor: 'traditional' },
  plugins: { available_on_server: { acl: true, cors: true }, enabled_in_cluster: ['acl', 'cors'] },
}
const upgraded = { ...info, version: '3.16.0.5' }
const morePlugins = { ...info.plugins, available_on_server: ['acl', 'cors', 'jwt'] }
const services = '/schemas/services'
const acl = '/schemas/plugins/acl'
const original = { fields: [{ name: { type: 'string' } }] }
const updated = { fields: [...original.fields, { enabled: { type: 'boolean' } }] }
const plugin = ({ fields }) => ({ fields: [{ config: { type: 'record', fields } }] })

function gateway() {
  const responses = { '/': info, [services]: original, [acl]: plugin(original) }
  const calls = []
  const client = new KongService({ url: 'https://gateway.example.org', headers: {} }, (url) => {
    const path = new URL(url).pathname
    calls.push(path)
    const data = responses[path]
    return typeof data === 'function' ? data() : Response.json(data)
  })
  const schema = (path = services) => client.get(path, 300000)
  return { client, schema, calls, responses }
}

for (const [change, metadata] of [
  ['version', upgraded],
  ['edition', { ...info, edition: 'enterprise' }],
  ['router flavor', { ...info, configuration: { ...info.configuration, router_flavor: 'expressions' } }],
  ['available plugins', { ...info, plugins: morePlugins }],
  ['enabled plugins', { ...info, plugins: { ...info.plugins, enabled_in_cluster: ['acl'] } }],
]) {
  test(`forced refresh picks up new fields after a change in ${change}`, async () => {
    const { client, schema, calls, responses } = gateway()
    await client.info()
    assert.deepEqual(await schema(), original)
    assert.deepEqual(await schema(acl), plugin(original))
    responses['/'] = metadata
    responses[services] = updated
    responses[acl] = plugin(updated)
    await client.info()
    assert.deepEqual(await schema(), original)
    await Promise.all([client.info(true), client.info(true)])
    const [entity, config] = await Promise.all([schema(), schema(acl)])
    assert.deepEqual(entity, updated)
    assert.deepEqual(config, plugin(updated))
    assert.deepEqual(await schema(), updated)
    assert.deepEqual(await schema(acl), plugin(updated))
    assert.deepEqual(calls, ['/', services, acl, '/', services, acl])
  })
}

test('equivalent and invalid metadata preserve schemas and the last valid comparison', async () => {
  const { client, schema, calls, responses } = gateway()
  await client.info()
  await schema()
  responses['/'] = {
    ...info,
    hostname: 'another-host',
    edition: 'community',
    plugins: { available_on_server: ['cors', 'acl'], enabled_in_cluster: ['cors', 'acl'] },
  }
  const refreshed = await client.info(true)
  assert.deepEqual(refreshed.plugins, ['cors', 'acl'])
  assert.deepEqual(refreshed.enabled, ['cors', 'acl'])
  responses['/'] = { ...upgraded, configuration: {} }
  await assert.rejects(client.info(true), { status: 502 })
  assert.deepEqual(await schema(), original)
  responses['/'] = upgraded
  responses[services] = updated
  await client.info()
  assert.deepEqual(await schema(), updated)
  assert.deepEqual(calls, ['/', services, '/', '/', '/', services])
})

test('metadata expiry invalidates only schemas on the changed node', async (t) => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const first = gateway()
  const second = gateway()
  for (const node of [first, second]) {
    await node.client.info()
    await node.schema()
  }
  first.responses['/'] = upgraded
  first.responses[services] = updated
  now = 30000
  await first.client.info()
  assert.deepEqual(await first.schema(), updated)
  assert.deepEqual(await second.schema(), original)
  assert.deepEqual(first.calls, ['/', services, '/', services])
  assert.deepEqual(second.calls, ['/', services])
})

test('a late schema response cannot replace the schema fetched after an upgrade', async () => {
  const { client, schema, calls, responses } = gateway()
  await client.info()
  const pending = Promise.withResolvers()
  responses[acl] = () => pending.promise
  const stale = schema(acl)
  responses['/'] = upgraded
  await client.info(true)
  responses[acl] = plugin(updated)
  const fresh = schema(acl)
  assert.deepEqual(calls, ['/', acl, '/', acl])
  assert.deepEqual(await fresh, plugin(updated))
  pending.resolve(Response.json(plugin(original)))
  await stale
  assert.deepEqual(await schema(acl), plugin(updated))
  assert.equal(calls.length, 4)
})

test('metadata invalidated by a plugin write cannot evict newer schemas or reset the key', async () => {
  const { client, schema, calls, responses } = gateway()
  await client.info()
  await schema()
  const started = Promise.withResolvers()
  const write = Promise.withResolvers()
  responses['/plugins/acl'] = () => {
    started.resolve()
    return write.promise
  }
  const deleting = client.write('/plugins/acl', 'DELETE')
  await started.promise
  const pending = Promise.withResolvers()
  responses['/'] = () => pending.promise
  const stale = client.info(true)
  write.resolve(new Response(null, { status: 204 }))
  await deleting
  responses['/'] = upgraded
  responses[services] = updated
  await client.info()
  assert.deepEqual(await schema(), updated)
  pending.resolve(Response.json(info))
  await stale
  assert.equal((await client.info()).version, upgraded.version)
  await client.info(true)
  assert.deepEqual(await schema(), updated)
  assert.deepEqual(calls, ['/', services, '/plugins/acl', '/', '/', services, '/'])
})

test('an unavailable schema after upgrade surfaces the error and can be retried', async () => {
  const { client, schema, responses } = gateway()
  await client.info()
  await schema()
  responses['/'] = upgraded
  await client.info(true)
  responses[services] = () => Response.json({ message: 'Unavailable' }, { status: 503 })
  await assert.rejects(schema(), { status: 503 })
  responses[services] = updated
  assert.deepEqual(await schema(), updated)
})
