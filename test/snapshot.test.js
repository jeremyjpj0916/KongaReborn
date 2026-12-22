import test from 'node:test'
import assert from 'node:assert/strict'
import { collections } from '../api/entities.js'
import { MAX_WRITE_BYTES } from '../api/limits.js'
import { plan, restore, snapshot } from '../api/services/SnapshotsService.js'

const row = () => ({ id: crypto.randomUUID() })
function file(overrides) {
  const data = Object.fromEntries(Object.keys(collections).map((key) => [key, []]))
  return { format: 'konga-reborn/1', data: { ...data, ...overrides } }
}

function rejectsBeforeWrite(data, pattern) {
  let calls = 0
  const post = async (path, method, body) => {
    calls++
    return body
  }
  assert.throws(() => restore(post, plan(file(data))), pattern)
  assert.equal(calls, 0)
}

test('plan rejects duplicate UUIDs within collections and conflicting nested owners', () => {
  const service = row()
  rejectsBeforeWrite(
    { services: [service, { id: service.id.toUpperCase() }] },
    /Duplicate ID in services/,
  )
  const target = row()
  rejectsBeforeWrite(
    {
      upstreams: [
        { ...row(), targets: [target] },
        { ...row(), targets: [target] },
      ],
    },
    /Duplicate ID in upstreams\/.*\/targets/,
  )
  rejectsBeforeWrite(
    { upstreams: [{ ...row(), targets: [{ ...target, upstream: row() }] }] },
    new RegExp(target.id + '.*conflicting upstream'),
  )
  rejectsBeforeWrite({ services: [{ id: [service.id] }] }, /Invalid ID in services/)
  assert.equal(plan(file({ services: [service], consumers: [service] })).length, 2)
})

test('plan checks internal references before any POST', () => {
  for (const [collection, field, value] of [
    ['routes', 'service', row()],
    ['plugins', 'service', row()],
    ['plugins', 'route', row()],
    ['plugins', 'consumer', row()],
    ['services', 'client_certificate', row()],
    ['services', 'ca_certificates', [row().id]],
    ['upstreams', 'client_certificate', row()],
    ['keys', 'set', row()],
    ['snis', 'certificate', row()],
    ['snis', 'certificate', null],
  ]) {
    const entity = { ...row(), [field]: value }
    rejectsBeforeWrite(
      { ca_certificates: [row()], [collection]: [entity] },
      new RegExp(collection + ' ' + entity.id + '.*' + field),
    )
  }
})

test('plan preserves supported relationships, optional nulls and external dependencies', () => {
  const certificate = row()
  const ca = row()
  const set = row()
  const service = row()
  const route = row()
  const consumer = row()
  const plugin = {
    ...row(),
    consumer,
    route,
    service,
    consumer_group: row(),
    config: { key: '{vault://env/key}' },
  }
  const actions = plan(
    file({
      certificates: [{ ...certificate, snis: ['example.org'] }],
      snis: [{ ...row(), certificate }],
      ca_certificates: [ca],
      'key-sets': [set],
      keys: [{ ...row(), set }],
      services: [{ ...service, client_certificate: certificate, ca_certificates: [ca.id] }],
      consumers: [consumer],
      routes: [
        { ...route, service },
        { ...row(), service: null },
      ],
      plugins: [{ ...row(), service: null, consumer: null, route: null }, plugin],
    }),
  )
  assert.deepEqual(actions[1], ['certificates', certificate])
  assert.deepEqual(actions.at(-1), ['plugins', plugin])
})

test('plan drops the consumer type that Kong Enterprise exports but refuses on import', () => {
  const consumer = { ...row(), username: 'Demo' }
  const vault = { ...row(), type: 'kept' }
  const exported = { ...consumer, type: 0, username_lower: 'demo', created_at: 1000 }
  assert.deepEqual(plan(file({ vaults: [vault], consumers: [exported] })), [
    ['vaults', vault],
    ['consumers', consumer],
  ])
})

test('plan limits normalized JSON in UTF-8 bytes, including a multibyte final action', () => {
  const plugin = { ...row(), config: { text: 'é' } }
  const padding = MAX_WRITE_BYTES - Buffer.byteLength(JSON.stringify(plugin))
  plugin.config.text += 'x'.repeat(padding - 1)
  const data = { services: [row()], plugins: [{ ...plugin, created_at: 1000 }] }
  for (const length of [MAX_WRITE_BYTES - 1, MAX_WRITE_BYTES]) {
    const actions = plan(file(data))
    assert.equal(Buffer.byteLength(JSON.stringify(actions.at(-1)[1])), length)
    plugin.config.text += 'x'
  }
  rejectsBeforeWrite(data, new RegExp(plugin.id + '.*1 MiB'))
})

test('restore counts only confirmed UUIDs and stops before the next write', async () => {
  const services = [row(), row(), row()]
  for (const result of [null, undefined, {}, row(), { id: [services[1].id] }]) {
    const writes = []
    const progress = []
    const api = async (path, method, body) => {
      writes.push([path, method, body.id])
      return writes.length === 1 ? { id: body.id.toUpperCase() } : result
    }
    await assert.rejects(
      restore(api, plan(file({ services })), (count) => progress.push(count)),
      new RegExp(services[1].id + ' after 1 successful writes.*UUID'),
    )
    assert.deepEqual(
      writes,
      services.slice(0, 2).map(({ id }) => ['services', 'POST', id]),
    )
    assert.deepEqual(progress, [1])
  }
})

test('export shrinks oversized pages without losing the first page or opaque cursor', async () => {
  const services = [row(), row(), row()]
  const calls = []
  const cursor = 'a+/= &'
  const api = async (path) => {
    if (!path.startsWith('services?')) return { data: [] }
    const params = new URLSearchParams(path.split('?')[1])
    const size = Number(params.get('size'))
    const offset = params.get('offset')
    calls.push([size, offset])
    if (size === 100) throw Object.assign(new Error(), { code: 'PAGE_TOO_LARGE' })
    if (!offset) return { data: [services[0]], offset: cursor }
    if (size > 25) throw new Error('Kong response exceeds 16 MiB. Use a smaller page.')
    if (offset === cursor) return { data: [services[1]], offset: 'end' }
    return { data: [services[2]] }
  }
  const result = await snapshot(api, { name: 'test' }, '3.9.5')
  assert.deepEqual(result.data.services, services)
  assert.deepEqual(calls, [
    [100, null],
    [50, null],
    [50, cursor],
    [25, cursor],
    [25, 'end'],
  ])
})

test('export still stops on a non-adjacent cursor cycle', async () => {
  const cursors = ['a', 'b', 'a']
  const api = async (path) => ({
    data: [],
    offset: path.startsWith('services?') ? cursors.shift() : null,
  })
  await assert.rejects(snapshot(api, {}, ''), /Repeated pagination cursor for services/)
})

test('export stops shrinking at one row and identifies the collection', async () => {
  const sizes = []
  const api = async (path) => {
    if (!path.startsWith('plugins?')) return { data: [] }
    sizes.push(Number(new URLSearchParams(path.split('?')[1]).get('size')))
    if (sizes.length > 8) throw new Error('too many retries')
    throw new Error('Kong response exceeds 16 MiB')
  }
  await assert.rejects(snapshot(api, {}, ''), /single entry in plugins exceeds 16 MiB/)
  assert.deepEqual(sizes, [100, 50, 25, 12, 6, 3, 1])
})

test('failed export drains three active reads without starting more pages or collections', async () => {
  const gate = Promise.withResolvers()
  const calls = []
  let finished = false
  const api = async (path) => {
    calls.push(path)
    if (calls.length === 1) throw new Error('first failure')
    if (calls.length > 4) throw new Error('unexpected read')
    await gate.promise
    return { data: [], offset: 'next' }
  }
  const result = assert.rejects(snapshot(api, {}, ''), /first failure/).then(() => {
    finished = true
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(finished, false)
  gate.resolve()
  await result
  assert.equal(calls.length, 4)
})
