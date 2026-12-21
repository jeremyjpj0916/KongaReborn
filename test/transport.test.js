import test from 'node:test'
import assert from 'node:assert/strict'
import { KongService } from '../api/services/KongService.js'
import { gateway } from '../web/api.js'

const node = { url: 'https://gateway.example.org', headers: {} }
const info = {
  version: '3.16.0.5',
  configuration: { database: 'postgres', role: 'traditional' },
  plugins: { available_on_server: { acl: true }, enabled_in_cluster: ['acl'] },
}

test('malformed metadata fails shared reads and never authorizes a write or enters the cache', async () => {
  const invalid = [
    null,
    { ...info, version: '2.8.0' },
    { ...info, version: ['3.9.5'] },
    { ...info, configuration: {} },
    { ...info, configuration: { database: 'postgres', role: [] } },
    { ...info, plugins: { available_on_server: 'acl' } },
    { ...info, plugins: { enabled_in_cluster: [null] } },
  ]
  let reads = 0
  let writes = 0
  const client = new KongService(node, (url, { method }) => {
    if (method !== 'GET') writes++
    const index = reads++
    return Response.json(index < invalid.length ? invalid[index] : info)
  })
  for (const _ of invalid) {
    await Promise.all([
      assert.rejects(client.info(), { status: 502 }),
      assert.rejects(client.write('/services', 'POST', {}), { status: 502 }),
    ])
  }
  assert.equal(reads, invalid.length)
  assert.equal(writes, 0)
  assert.deepEqual((await client.info()).plugins, ['acl'])
})

test('fresh metadata bypasses the TTL, shares pending reads and respects plugin invalidation', async (t) => {
  let now = 0
  let reads = 0
  t.mock.method(Date, 'now', () => now)
  const client = new KongService(node, (url, { method }) => {
    if (method === 'POST') return Response.json({ id: crypto.randomUUID() }, { status: 201 })
    return Response.json({ ...info, hostname: 'node-' + ++reads })
  })
  assert.equal((await client.info()).hostname, 'node-1')
  now = 29999
  assert.equal((await client.info()).hostname, 'node-1')
  const results = await Promise.all([client.info(true), client.info(), client.info()])
  assert.ok(results.every((result) => result.hostname === 'node-2'))
  now += 30000
  assert.equal((await client.info()).hostname, 'node-3')
  await client.write('/services/' + crypto.randomUUID() + '/plugins', 'POST', {})
  assert.equal((await client.info()).hostname, 'node-4')
})

test('invalid schemas retry immediately, then share a validated schema for five minutes', async (t) => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const schema = { fields: [{ name: { type: 'string' } }] }
  const plugin = { fields: [{ config: { type: 'record', fields: schema.fields } }] }
  for (const [endpoint, valid, invalid] of [
    [
      '/schemas/services',
      schema,
      [null, {}, { fields: [] }, { fields: [{}] }, { fields: [{ name: {} }] }],
    ],
    [
      '/schemas/plugins/acl',
      plugin,
      [schema, { fields: [{ config: { type: 'record', fields: [null] } }] }],
    ],
  ]) {
    let calls = 0
    const client = new KongService(node, () => {
      const index = calls++
      return Response.json(index < invalid.length ? invalid[index] : valid)
    })
    const read = () => client.get(endpoint, 300000)
    for (const _ of invalid) await assert.rejects(read(), { status: 502 })
    assert.deepEqual(await Promise.all([read(), read()]), [valid, valid])
    now += 299999
    assert.deepEqual(await read(), valid)
    assert.equal(calls, invalid.length + 1)
    now++
    await read()
    assert.equal(calls, invalid.length + 2)
  }
})

test('Kong and browser POSTs require a 201 entity with the requested or newly assigned UUID', async (t) => {
  const id = crypto.randomUUID()
  const created = (data) => Response.json(data, { status: 201 })
  let respond
  const client = new KongService(node, (url, { method }) =>
    method === 'GET' ? Response.json(info) : respond(),
  )
  t.mock.method(globalThis, 'fetch', () => respond())
  const api = gateway('stableopaqueid')
  for (const invalid of [
    () => new Response(null, { status: 204 }),
    () => new Response(null, { status: 201 }),
    () => Response.json({ id }),
    () => created({}),
    () => created({ id: 'invalid' }),
    () => created({ id: [id] }),
    () => created({ id: crypto.randomUUID() }),
    () => created({ id, message: 'failed' }),
    () => created({ id, error: 'failed' }),
  ]) {
    respond = invalid
    await assert.rejects(client.write('/services', 'POST', { id }), { status: 502 })
    await assert.rejects(api('services', 'POST', { id }), { outcomeUnknown: true })
  }
  respond = () => created({ id })
  for (const body of [{}, { id: id.toUpperCase() }]) {
    assert.deepEqual(await client.write('/services', 'POST', body), { status: 201, data: { id } })
    assert.deepEqual(await api('services', 'POST', body), { id })
  }
})

test('empty DELETE and health PUT responses still succeed', async (t) => {
  const target = 'upstreams/' + crypto.randomUUID() + '/targets/' + crypto.randomUUID()
  const empty = (url, { method }) =>
    method === 'GET' ? Response.json(info) : new Response(null, { status: method === 'PUT' ? 200 : 204 })
  const client = new KongService(node, empty)
  t.mock.method(globalThis, 'fetch', empty)
  for (const [path, method] of [
    [target + '/healthy', 'PUT'],
    [target, 'DELETE'],
  ]) {
    assert.equal((await client.write('/' + path, method)).data, null)
    assert.equal(await gateway('stableopaqueid')(path, method), null)
  }
})

test('oversize pages have a specific code that survives the browser transport', async (t) => {
  const stream = new ReadableStream({
    start(controller) {
      const chunk = new Uint8Array(1024 * 1024)
      for (let i = 0; i < 17; i++) controller.enqueue(chunk)
      controller.close()
    },
  })
  const client = new KongService(node, () => new Response(stream))
  const expected = { status: 502, code: 'PAGE_TOO_LARGE' }
  await assert.rejects(client.list('/services', {}), expected)
  t.mock.method(globalThis, 'fetch', () => Response.json({ code: expected.code }, { status: 502 }))
  await assert.rejects(gateway('stableopaqueid')('services'), expected)
})

test('browser deadlines cover stalled fetch and body reads, abort once and allow recovery', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = new Promise(() => {})
  const bodyStarted = Promise.withResolvers()
  const calls = []
  t.mock.method(globalThis, 'fetch', (url, { signal }) => {
    calls.push({ url, signal })
    if (calls.length === 1) return pending
    if (calls.length === 2)
      return {
        status: 201,
        text() {
          bodyStarted.resolve()
          return pending
        },
      }
    return Response.json({ data: [] })
  })
  const nodes = gateway()()
  t.mock.timers.tick(15000)
  await assert.rejects(nodes, { message: /timed out/, outcomeUnknown: false })
  assert.equal(calls[0].url, '/api/nodes')
  assert.ok(calls[0].signal.aborted)
  const api = gateway('stableopaqueid')
  const write = api('services', 'POST', {})
  await bodyStarted.promise
  t.mock.timers.tick(30000)
  await assert.rejects(write, { message: /unknown.*before retrying/, outcomeUnknown: true, status: 201 })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, '/api/stableopaqueid/services')
  assert.ok(calls[1].signal.aborted)
  assert.deepEqual(await api('services'), { data: [] })
})

test('browser distinguishes rejected writes from uncertain outcomes without replaying them', async (t) => {
  const responses = [
    () => Response.json({ message: 'Invalid', fields: { host: 'required' } }, { status: 400 }),
    () => Response.json({ message: 'Gateway timeout' }, { status: 504 }),
    () => Promise.reject(new TypeError('connection lost')),
  ]
  const transport = t.mock.method(globalThis, 'fetch', () => responses.shift()())
  const api = gateway('stableopaqueid')
  const patch = () => api('services/' + crypto.randomUUID(), 'PATCH', { host: '' })
  await assert.rejects(patch(), { message: /host.*required/, status: 400, outcomeUnknown: false })
  await assert.rejects(patch(), {
    message: /Gateway timeout.*unknown/,
    status: 504,
    outcomeUnknown: true,
  })
  await assert.rejects(patch(), { message: /unknown/, outcomeUnknown: true })
  assert.equal(transport.mock.callCount(), 3)
})
