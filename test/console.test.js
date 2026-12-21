import test from 'node:test'
import assert from 'node:assert/strict'
import { buildServer } from '../api/server.js'
import { KongService } from '../api/services/KongService.js'
import { plan, restore, snapshot } from '../api/services/SnapshotsService.js'
import { format, parse, delta } from '../web/form.js'

const password = crypto.randomUUID()
const env = { KONGA_PASSWORD: password }
const auth = { authorization: 'Basic ' + Buffer.from('admin:' + password).toString('base64') }
const headers = { ...auth, 'x-konga-request': '1' }
const node = { url: 'https://gateway.example.org', headers: {} }
const info = { version: '3.16.0.5', configuration: { database: 'postgres', role: 'traditional' } }
async function nodePath(app) {
  const nodes = (await app.inject({ url: '/api/nodes', headers })).json().nodes
  return '/api/' + nodes[0].id + '/'
}
function server(t, transport, settings = env) {
  const app = buildServer(settings, { transport, serveUI: false })
  t.after(() => app.close())
  return app
}

test('authentication is mandatory and read-only users cannot write', async (t) => {
  assert.throws(() => buildServer({}), /KONGA_PASSWORD/)
  const app = server(t, () => assert.fail('No gateway call expected'), {
    KONGA_USERS: JSON.stringify([{ username: 'admin', password, readOnly: true }]),
  })
  assert.equal((await app.inject('/api/nodes')).statusCode, 401)
  assert.equal((await app.inject({ url: '/api/nodes', headers })).json().nodes[0].readOnly, true)
  assert.equal(
    (await app.inject({ url: (await nodePath(app)) + 'services', method: 'POST', headers, payload: {} }))
      .statusCode,
    403,
  )
})
test('node workspace and credentials stay scoped to the selected connection', async (t) => {
  const nodes = ['west', 'east'].map((name) => ({
    name,
    workspace: name,
    kong_admin_url: node.url + '/admin/',
    token: crypto.randomUUID(),
  }))
  const app = server(
    t,
    (url, options) => {
      assert.equal(url, node.url + '/admin/east/services?size=25')
      assert.equal(options.headers['Kong-Admin-Token'], nodes[1].token)
      return Response.json({ data: [] })
    },
    { ...env, KONGA_NODES: JSON.stringify(nodes) },
  )
  const result = await app.inject({ url: '/api/nodes', headers })
  assert.deepEqual(Object.keys(result.json().nodes[0]).sort(), [
    'auth',
    'id',
    'name',
    'readOnly',
    'workspace',
  ])
  assert.equal(
    (await app.inject({ url: '/api/' + result.json().nodes[1].id + '/services', headers })).statusCode,
    200,
  )
})
test('invalid routes, page sizes and missing write header fail before transport', async (t) => {
  const app = server(t, () => assert.fail('No gateway call expected'))
  for (const path of [
    'other',
    'services?size=500',
    'schemas/unknown',
    'services/missing/routes',
    'consumers/invalid/key-auth',
  ]) {
    assert.equal((await app.inject({ url: (await nodePath(app)) + path, headers })).statusCode, 400)
  }
  assert.equal(
    (
      await app.inject({
        url: (await nodePath(app)) + 'services',
        method: 'POST',
        headers: auth,
        payload: {},
      })
    ).statusCode,
    403,
  )
})
test('twenty concurrent identical reads share one call, then data is fresh', async () => {
  let count = 0
  const client = new KongService(node, async () => Response.json({ data: [++count] }))
  const results = await Promise.all(Array.from({ length: 20 }, () => client.list('/routes', {})))
  assert.equal(count, 1)
  assert.ok(results.every((page) => page.data[0] === 1))
  assert.deepEqual((await client.list('/routes', {})).data, [2])
})
test('metadata is reused, errors are retried and plugin changes refresh inventory', async () => {
  let reads = 0
  const client = new KongService(node, async (url, { method }) => {
    if (method === 'POST') return Response.json({ id: crypto.randomUUID() }, { status: 201 })
    if (++reads === 1) return Response.json({ message: 'unavailable' }, { status: 503 })
    return Response.json(info)
  })
  await assert.rejects(client.info(), { status: 503 })
  await client.info()
  await client.write('/services', 'POST', {})
  await client.write('/plugins', 'POST', {})
  await client.info()
  assert.equal(reads, 3)
})
test('cursor pagination preserves opaque offsets and tag filters', async () => {
  const calls = []
  const client = new KongService(node, async (url) => {
    calls.push(url)
    return Response.json({ data: [], next: calls.length === 1 ? '/routes?offset=a%2Bb%3D%3D' : null })
  })
  const page = await client.list('/routes', { tags: 'a,b' })
  assert.equal(page.offset, 'a+b==')
  await client.list('/routes', { tags: 'a,b', offset: page.offset })
  assert.equal(calls[1], node.url + '/routes?size=25&offset=a%2Bb%3D%3D&tags=a%2Cb')
})
test('DB-less gateways reject writes and unsupported versions report the problem', async () => {
  const client = new KongService(node, async () =>
    Response.json({ ...info, configuration: { database: 'off' } }),
  )
  await assert.rejects(client.write('/services', 'POST', {}), { status: 403 })
  await assert.rejects(
    new KongService(node, async () => Response.json({ version: '2.8.0' })).info(),
    /3\.x/,
  )
})
test('preserve Kong field errors and successful empty deletes', async (t) => {
  const app = server(t, (url, { method }) => {
    if (method === 'GET') return Response.json(info)
    if (method === 'DELETE') return new Response(null, { status: 204 })
    return Response.json({ message: 'validation failed', fields: { host: 'required' } }, { status: 400 })
  })
  const { revision } = (await app.inject({ url: '/api/nodes', headers: auth })).json()
  const headers = { ...auth, 'x-konga-request': '1', 'x-konga-revision': revision }
  const response = await app.inject({
    url: (await nodePath(app)) + 'services',
    method: 'POST',
    payload: {},
    headers,
  })
  assert.equal(response.statusCode, 400)
  assert.equal(response.json().fields.host, 'required')
  assert.equal(
    (
      await app.inject({
        url: (await nodePath(app)) + 'services/' + crypto.randomUUID(),
        method: 'DELETE',
        headers,
      })
    ).statusCode,
    204,
  )
})
test('schema editor preserves types and sends changed fields only', () => {
  for (const [type, value] of [
    ['boolean', false],
    ['integer', 0],
    ['foreign', { id: crypto.randomUUID() }],
    ['record', { a: 2 }],
    ['array', ['a', 'b']],
  ]) {
    const spec = { type, elements: { type: 'string' } }
    assert.deepEqual(parse(format(value, spec), spec), value)
  }
  assert.deepEqual(
    delta({ name: 'a', enabled: true }, { id: '123', updated_at: 8, name: 'a', enabled: false }),
    { enabled: false },
  )
})
test('snapshot awaits nested target pages and restore stops on failure', async () => {
  const id = crypto.randomUUID()
  const file = await snapshot(
    async (path) => {
      if (path.startsWith('upstreams?')) return { data: [{ id }] }
      if (path.startsWith('upstreams/'))
        return {
          data: [{ id: crypto.randomUUID(), upstream: { id } }],
          offset: path.includes('offset') ? null : 'next',
        }
      return { data: [] }
    },
    { name: 'test' },
    '3.9.5',
  )
  const actions = plan(file)
  assert.equal(actions.length, 3)
  assert.equal(actions[2][0], 'upstreams/' + id + '/targets')
  assert.ok(!actions[1][1].upstream)
  let calls = 0
  await assert.rejects(
    restore(async (_path, _method, body) => {
      if (++calls === 2) throw new Error('duplicate')
      return { id: body.id }
    }, actions),
    /after 1 successful writes/,
  )
  assert.equal(calls, 2)
})

test('stale tabs never resolve reordered or retargeted destinations by position', async (t) => {
  const a = { name: 'A', workspace: 'dev', kong_admin_url: 'https://a.example.org' }
  const b = { name: 'B', workspace: 'prod', kong_admin_url: 'https://b.example.org' }
  const writes = []
  function start(nodes) {
    return server(
      t,
      async (url, options) => {
        if (options.method === 'GET') return Response.json(info)
        writes.push(url)
        return Response.json({ id: crypto.randomUUID() }, { status: 201 })
      },
      { ...env, KONGA_NODES: JSON.stringify(nodes) },
    )
  }
  const first = start([a, b])
  const url = (await nodePath(first)) + 'services'
  const revisionOf = async (app) => (await app.inject({ url: '/api/nodes', headers })).json().revision
  const revision = await revisionOf(first)
  const write = (app, path = url, version = revision) =>
    app.inject({
      url: path,
      headers: { ...headers, 'x-konga-revision': version },
      method: 'POST',
      payload: { host: 'example.org' },
    })
  const reordered = start([b, a])
  assert.equal((await write(reordered)).statusCode, 409)
  assert.equal((await write(reordered, url, await revisionOf(reordered))).statusCode, 201)
  for (const nodes of [
    [b],
    [{ ...a, workspace: 'prod' }],
    [{ ...a, kong_admin_url: b.kong_admin_url }],
  ]) {
    const changed = start(nodes)
    assert.equal((await write(changed, url, await revisionOf(changed))).statusCode, 409)
  }
  const proxy = start([{ ...a, kong_api_key: crypto.randomUUID() }])
  const rotated = start([{ ...a, kong_api_key: crypto.randomUUID() }])
  assert.equal((await write(rotated, url, await revisionOf(proxy))).statusCode, 409)
  assert.equal((await write(first, '/api/0/services')).statusCode, 409)
  assert.deepEqual(writes, ['https://a.example.org/dev/services'])
})
