import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import assets from '@fastify/static'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_WRITE_BYTES } from './limits.js'
import { config } from './config.js'
import { loginLimiter } from './logins.js'
import { KongService, GatewayError } from './services/KongService.js'
import { collections, credentials, schemas, identity, pluginName } from './entities.js'

const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const hashedAssets = join(dist, 'assets') + sep

function check(condition) {
  if (!condition) throw new GatewayError(400, 'Invalid Kong path or parameters')
}

// Only expose paths used by the console. IDs and parent relationships are validated
// before constructing each endpoint. Query parameters are rebuilt separately.
function endpoint(parts, method) {
  const [root, parent, child, id, action] = parts
  check(Object.hasOwn(collections, root))
  if (parts.length > 1) check(identity.test(parent))
  if (parts.length > 2) {
    check(
      (root === 'consumers' && Object.hasOwn(credentials, child)) ||
        (root === 'upstreams' &&
          (child === 'targets' || (child === 'health' && method === 'GET' && parts.length === 3))) ||
        (root === 'services' && child === 'routes') ||
        (['services', 'routes', 'consumers'].includes(root) && child === 'plugins'),
    )
    if (parts.length > 3) check(identity.test(id))
  }
  if (method === 'PUT')
    check(parts.length === 5 && child === 'targets' && ['healthy', 'unhealthy'].includes(action))
  else if (method === 'GET' || method === 'POST') check([1, 3].includes(parts.length))
  else check([2, 4].includes(parts.length))
  return '/' + parts.join('/')
}

// Without this setting, every client behind a reverse proxy shares one address.
function trustProxy(value) {
  if (!value?.trim()) return false
  return value.split(',').map((address) => address.trim())
}

export function buildServer(env = process.env, { transport, serveUI = true } = {}) {
  const { authenticate, nodes } = config(env)
  // A proxy can route by credential. Never reuse a previous process's write context
  // or derive a public identifier from a secret.
  const revision = randomUUID()
  const clients = new Map(nodes.map((node) => [node.id, new KongService(node, transport)]))
  const logins = loginLimiter()
  const app = Fastify({
    bodyLimit: MAX_WRITE_BYTES,
    // HEAD skips the write checks, so never let it reach the gateway handler.
    exposeHeadRoutes: false,
    trustProxy: trustProxy(env.KONGA_TRUST_PROXY),
  })
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'same-origin',
      'content-security-policy':
        "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    })
    const { authorization } = req.headers
    const wait = authorization ? logins.wait(req.ip) : 0
    if (wait)
      return reply
        .code(429)
        .header('retry-after', wait)
        .send({ message: 'Too many failed sign-in attempts. Try again in ' + wait + ' seconds.' })
    const user = authenticate(authorization)
    if (!user) {
      // Browsers probe without credentials before prompting. That is not a guess.
      if (authorization) logins.fail(req.ip)
      return reply
        .code(401)
        .header('www-authenticate', 'Basic realm="Konga Reborn", charset="UTF-8"')
        .send({ message: 'Sign in required' })
    }
    req.user = user
    if (
      !['GET', 'HEAD'].includes(req.method) &&
      (user.readOnly ||
        req.headers['x-konga-request'] !== '1' ||
        (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin'))
    )
      return reply.code(403).send({ message: 'Write not allowed' })
  })
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof GatewayError)
      return reply.code(err.status).send({ message: err.message, fields: err.fields, code: err.code })
    const code = err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500
    if (code === 500) console.error(err)
    reply.code(code).send({
      message:
        code === 500
          ? 'Unexpected server error'
          : code === 413
            ? 'Request exceeds the 1 MiB limit'
            : 'Invalid request',
    })
  })
  app.get('/api/nodes', async (req) => ({
    revision,
    user: req.user,
    nodes: nodes.map(({ id, name, workspace, readOnly, auth }) => ({
      auth,
      id,
      name,
      workspace,
      readOnly: readOnly || req.user.readOnly,
    })),
  }))
  app.route({
    method: ['GET', 'POST', 'PATCH', 'DELETE', 'PUT'],
    url: '/api/:node/*',
    async handler(req, reply) {
      const client = clients.get(req.params.node)
      if (!client)
        throw new GatewayError(
          409,
          'This connection has changed or is unavailable. Refresh and select a gateway.',
        )
      if (
        (req.method !== 'GET' || req.headers['x-konga-revision'] !== undefined) &&
        req.headers['x-konga-revision'] !== revision
      )
        throw new GatewayError(409, 'Gateway configuration changed. Refresh and verify the destination.')
      const parts = req.params['*'].split('/')
      const [root, kind, plugin] = parts
      const method = req.method
      if (method === 'GET') {
        if (root === 'info' && parts.length === 1) return client.info(req.query.refresh === '1')
        if (root === 'status' && parts.length === 1) return client.get('/status')
        if (root === 'schemas') {
          check(Object.hasOwn(schemas, kind))
          check(
            parts.length === 2 || (parts.length === 3 && kind === 'plugins' && pluginName.test(plugin)),
          )
          return client.get('/schemas/' + schemas[kind] + (plugin ? '/' + plugin : ''), 300000)
        }
        const { size, offset, tags } = req.query
        check(
          size === undefined ||
            (typeof size === 'string' && /^\d{1,3}$/.test(size) && +size >= 1 && +size <= 100),
        )
        check(offset === undefined || (typeof offset === 'string' && offset.length <= 4096))
        check(tags === undefined || (typeof tags === 'string' && tags.length <= 1024))
        return client.list(endpoint(parts, method), { size, offset, tags })
      }
      const path = endpoint(parts, method)
      if (['POST', 'PATCH'].includes(method))
        check(req.body && typeof req.body === 'object' && !Array.isArray(req.body))
      else check(req.body === undefined)
      const result = await client.write(path, method, req.body)
      return reply.code(result.status).send(result.data)
    },
  })
  if (serveUI)
    app.register(assets, {
      root: dist,
      cacheControl: false,
      // Vite puts a content hash in these names, so a new build never reuses one.
      setHeaders(reply, path) {
        if (path.startsWith(hashedAssets))
          reply.header('cache-control', 'private, max-age=31536000, immutable')
        else if (!path.endsWith('.html')) reply.header('cache-control', 'private, no-cache')
      },
    })
  return app
}
