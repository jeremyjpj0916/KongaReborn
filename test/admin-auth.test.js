import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { config } from '../api/config.js'
import { once } from 'node:events'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { jwtVerify } from 'jose'
import { buildServer } from '../api/server.js'
import { adminAuth } from '../api/admin-auth.js'

const password = randomUUID()
const headers = {
  authorization: 'Basic ' + Buffer.from('admin:' + password).toString('base64'),
  'x-konga-request': '1',
}
const login = { KONGA_PASSWORD: password }
const info = { version: '3.16.0.5', configuration: { database: 'postgres' } }
const serviceId = randomUUID()
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = rsa.privateKey.export({ format: 'pem', type: 'pkcs8' })
const shared = randomUUID()
const basic = { type: 'basic_auth', username: 'gateway', password: randomUUID() + ':part' }
const key = randomUUID()
const issuer = randomUUID()

test('protected Admin API receives only the selected connection auth on metadata, schemas, lists and writes', async (t) => {
  const cases = [
    { name: 'Direct' },
    { name: 'Key', type: 'key_auth', kong_api_key: key },
    { name: 'Basic', ...basic },
    { name: 'HMAC', type: 'jwt', jwt_key: issuer, jwt_secret: shared },
    { name: 'RSA', type: 'jwt', jwt_algorithm: 'RS256', jwt_key: issuer, jwt_secret: pem },
    {
      name: 'Combined',
      authorization: 'Bearer ' + randomUUID(),
      token: randomUUID(),
      kong_api_key: randomUUID(),
    },
  ]
  const seen = []
  const upstream = createServer(async (req, res) => {
    const [, name, ...parts] = req.url.split('/')
    const entry = cases.find((c) => c.name === name)
    let ok =
      entry &&
      req.headers.apikey === entry.kong_api_key &&
      req.headers['kong-admin-token'] === entry.token
    const auth = req.headers.authorization
    if (entry?.type === 'jwt') {
      const isRsa = entry.jwt_algorithm === 'RS256'
      try {
        const { payload } = await jwtVerify(
          auth.slice(7),
          isRsa ? rsa.publicKey : new TextEncoder().encode(shared),
          {
            algorithms: [isRsa ? 'RS256' : 'HS256'],
            issuer,
            requiredClaims: ['iat', 'nbf', 'exp'],
          },
        )
        ok &&=
          auth.startsWith('Bearer ') &&
          payload.exp === payload.iat + 120 &&
          payload.nbf === payload.iat - 60
      } catch {
        ok = false
      }
    } else if (entry?.type === 'basic_auth') {
      ok &&= auth === 'Basic ' + Buffer.from(basic.username + ':' + basic.password).toString('base64')
    } else ok &&= auth === entry?.authorization
    req.resume()
    res.setHeader('content-type', 'application/json')
    if (!ok) {
      res.writeHead(401)
      res.end('{}')
      return
    }
    seen.push([name, req.method, parts.length ? '/' + parts.join('/') : ''])
    if (req.method === 'POST') {
      res.writeHead(201)
      res.end(JSON.stringify({ id: serviceId }))
      return
    }
    res.end(
      JSON.stringify(
        parts.length <= 1
          ? info
          : parts.includes('schemas')
            ? { fields: [{ name: { type: 'string' } }] }
            : { data: [] },
      ),
    )
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(() => upstream.close())
  const url = 'http://127.0.0.1:' + upstream.address().port
  const nodes = cases.map((entry) => ({
    ...entry,
    kong_admin_url: url + '/' + entry.name + (entry.name === 'RSA' ? '/' : ''),
    workspace: 'blue',
  }))
  const app = buildServer({ ...login, KONGA_NODES: JSON.stringify(nodes) }, { serveUI: false })
  t.after(() => app.close())
  const result = await app.inject({ url: '/api/nodes', headers })
  for (const value of [
    basic.password,
    issuer,
    key,
    shared,
    'PRIVATE KEY',
    cases.at(-1).token,
    cases.at(-1).authorization,
  ])
    assert.ok(!result.body.includes(value))
  const { revision, nodes: discovered } = result.json()
  assert.deepEqual(
    discovered.map((n) => n.name),
    cases.map((n) => n.name),
  )
  for (const { id, name } of discovered) {
    const prefix = '/api/' + id + '/'
    for (const path of ['info', 'schemas/services', 'services']) {
      const res = await app.inject({ url: prefix + path, headers })
      assert.equal(res.statusCode, 200, name + ' ' + path)
    }
    const res = await app.inject({
      url: prefix + 'services',
      headers: { ...headers, 'x-konga-revision': revision },
      method: 'POST',
      payload: { host: 'example.org' },
    })
    assert.equal(res.statusCode, 201, name)
    assert.deepEqual(seen.splice(0), [
      [name, 'GET', name === 'RSA' ? '/' : ''],
      [name, 'GET', '/blue/schemas/services'],
      [name, 'GET', '/blue/services?size=25'],
      [name, 'POST', '/blue/services'],
    ])
  }
})

test('JWT signing uses the current time for each call', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { sign } = adminAuth({ type: 'jwt', jwt_key: issuer, jwt_secret: shared })
  const first = await sign()
  now += 180000
  const second = await sign()
  assert.ok(first !== second)
  const verified = await jwtVerify(second, new TextEncoder().encode(shared), {
    algorithms: ['HS256'],
    issuer,
    currentDate: new Date(now),
  })
  assert.equal(verified.payload.iat, Math.floor(now / 1000))
})

test('incomplete or conflicting authentication fails at startup', () => {
  for (const fields of [
    { type: 'unknown' },
    { type: 'key_auth' },
    { type: 'basic_auth', username: 'a' },
    { ...basic, authorization: 'Bearer ' + key },
    { type: 'jwt', jwt_key: issuer },
    { type: 'jwt', jwt_key: issuer, jwt_algorithm: 'RS256', jwt_secret: shared },
    { type: 'jwt', jwt_key: issuer, jwt_algorithm: 'HS256', jwt_secret: pem },
    { type: 'jwt', jwt_key: issuer, jwt_secret: shared, jwt_algorithm: 'other' },
  ]) {
    assert.throws(
      () => adminAuth(fields),
      (err) => !err.message.includes(shared) && !err.message.includes(key),
    )
  }
})

test('single-gateway settings support mounted keys and separate admin tokens', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'konga-auth-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'key')
  const token = randomUUID()
  const connection = (options) => config({ ...login, KONG_ADMIN_TOKEN: token, ...options }).nodes[0]
  for (const algorithm of ['HS256', 'RS256']) {
    const asymmetric = algorithm === 'RS256'
    await writeFile(path, asymmetric ? pem : shared + '\n', { mode: 0o600 })
    const node = connection({
      KONG_ADMIN_AUTH_TYPE: 'jwt',
      KONG_ADMIN_JWT_KEY: issuer,
      KONG_ADMIN_JWT_ALGORITHM: algorithm,
      KONG_ADMIN_JWT_SECRET_FILE: path,
    })
    assert.equal(node.auth, 'Admin Token + JWT ' + algorithm)
    assert.ok(node.headers['Kong-Admin-Token'] === token)
    await jwtVerify(await node.sign(), asymmetric ? rsa.publicKey : new TextEncoder().encode(shared), {
      issuer,
      algorithms: [algorithm],
    })
  }
  const apiKey = connection({ KONG_ADMIN_AUTH_TYPE: 'key_auth', KONG_ADMIN_API_KEY: key })
  assert.ok(apiKey.headers.apikey === key)
  const upstream = connection({
    KONG_ADMIN_AUTH_TYPE: 'basic_auth',
    KONG_ADMIN_USERNAME: basic.username,
    KONG_ADMIN_PASSWORD: basic.password,
  })
  assert.ok(
    upstream.headers.Authorization ===
      'Basic ' + Buffer.from(basic.username + ':' + basic.password).toString('base64'),
  )
  assert.throws(
    () =>
      connection({
        KONG_ADMIN_AUTH_TYPE: 'jwt',
        KONG_ADMIN_JWT_KEY: issuer,
        KONG_ADMIN_JWT_SECRET_FILE: path,
        KONG_ADMIN_JWT_SECRET: shared,
      }),
    /only one/,
  )
})
