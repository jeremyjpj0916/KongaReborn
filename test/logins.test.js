import test from 'node:test'
import assert from 'node:assert/strict'
import { buildServer } from '../api/server.js'
import { loginLimiter } from '../api/logins.js'

const password = crypto.randomUUID()
const basic = (username, secret, scheme = 'Basic') => ({
  authorization: scheme + ' ' + Buffer.from(username + ':' + secret).toString('base64'),
})
const users = JSON.stringify([
  { username: 'admin', password },
  { username: 'viewer', password: password + '-viewer', readOnly: true },
])
function server(t, settings = {}, transport = () => assert.fail('No gateway call expected')) {
  const app = buildServer({ KONGA_USERS: users, ...settings }, { transport, serveUI: false })
  t.after(() => app.close())
  return (headers, options) => app.inject({ url: '/api/nodes', headers, ...options })
}

test('repeated bad passwords block the address, including a later correct guess', async (t) => {
  const get = server(t)
  // Neither anonymous probes nor another account's sign-ins change the count.
  for (let i = 0; i < 20; i++) {
    assert.equal((await get()).statusCode, 401)
    assert.equal((await get(basic(i % 2 ? 'admin' : 'missing', 'guess' + i))).statusCode, 401)
    if (i < 19) assert.equal((await get(basic('viewer', password + '-viewer'))).statusCode, 200)
  }
  const blocked = await get(basic('admin', password))
  assert.equal(blocked.statusCode, 429)
  assert.ok(+blocked.headers['retry-after'] > 0 && +blocked.headers['retry-after'] <= 60)
  assert.equal((await get(basic('admin', password), { remoteAddress: '192.0.2.8' })).statusCode, 200)
})

test('forwarded addresses count only when the proxy is trusted', async (t) => {
  const attempt = async (get) => {
    for (let i = 0; i < 20; i++)
      await get({ ...basic('admin', 'guess'), 'x-forwarded-for': '198.51.100.7' })
    return (await get({ ...basic('admin', password), 'x-forwarded-for': '198.51.100.8' })).statusCode
  }
  assert.equal(await attempt(server(t)), 429)
  assert.equal(await attempt(server(t, { KONGA_TRUST_PROXY: '' })), 429)
  assert.equal(await attempt(server(t, { KONGA_TRUST_PROXY: '10.0.0.0/8, 127.0.0.1' })), 200)
  assert.throws(() => server(t, { KONGA_TRUST_PROXY: 'anyone' }))
})

test('blocks expire and tracked addresses stay bounded', () => {
  const logins = loginLimiter({ limit: 2, period: 1000, capacity: 2 })
  logins.fail('a', 0)
  assert.equal(logins.wait('a', 0), 0)
  logins.fail('a', 500)
  assert.equal(logins.wait('a', 500), 1)
  assert.equal(logins.wait('a', 1000), 0)
  for (const address of ['a', 'a', 'b', 'c']) logins.fail(address, 2000)
  assert.equal(logins.wait('a', 2000), 0)
})

test('HEAD cannot reach the gateway and the auth scheme ignores case', async (t) => {
  const get = server(t)
  const viewer = basic('viewer', password + '-viewer', 'basic')
  const response = await get(viewer)
  assert.equal(response.statusCode, 200)
  assert.ok(!response.headers['content-security-policy'].includes('unsafe-inline'))
  const { nodes, revision } = response.json()
  const url = '/api/' + nodes[0].id + '/services/' + crypto.randomUUID()
  const head = await get({ ...viewer, 'x-konga-revision': revision }, { method: 'HEAD', url })
  assert.equal(head.statusCode, 404)
})

test('malformed settings and gateway errors produce readable messages', async (t) => {
  for (const key of ['KONGA_USERS', 'KONGA_NODES'])
    assert.throws(
      () => buildServer({ KONGA_PASSWORD: password, [key]: '[null]' }),
      new RegExp(key + ' must be a non-empty JSON array of objects'),
    )
  const get = server(t, {}, () => Response.json({ message: { nested: true } }, { status: 503 }))
  const admin = basic('admin', password)
  const { nodes } = (await get(admin)).json()
  const response = await get(admin, { url: '/api/' + nodes[0].id + '/status' })
  assert.equal(response.statusCode, 503)
  assert.equal(response.json().message, 'Kong rejected this request')
})
