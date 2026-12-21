import Fastify from 'fastify'
import assets from '@fastify/static'
import { fileURLToPath } from 'node:url'
import { config } from './config.js'
import { KongService, GatewayError } from './services/KongService.js'
import { collections, credentials, schemas, identity, pluginName } from './entities.js'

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

export function buildServer(env = process.env, { transport, serveUI = true } = {}) {
  const { authenticate, nodes } = config(env)
  const clients = nodes.map((node) => new KongService(node, transport))
  const app = Fastify({ bodyLimit: 1024 * 1024 })
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy':
        "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    })
    const user = authenticate(req.headers.authorization)
    if (!user)
      return reply
        .code(401)
        .header('www-authenticate', 'Basic realm="Konga Reborn", charset="UTF-8"')
        .send({ message: 'Sign in required' })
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
      return reply.code(err.status).send({ message: err.message, fields: err.fields })
    const code = err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500
    reply.code(code).send({ message: code === 500 ? 'Unexpected server error' : 'Invalid request' })
  })
  app.get('/api/nodes', async (req) => ({
    user: req.user,
    nodes: nodes.map(({ name, workspace, readOnly }, id) => ({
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
      check(/^\d+$/.test(req.params.node))
      const client = clients[req.params.node]
      check(client)
      const parts = req.params['*'].split('/')
      const [root, kind, plugin] = parts
      const method = req.method
      if (method === 'GET') {
        if (root === 'info' && parts.length === 1) return client.info()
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
      root: fileURLToPath(new URL('../dist/', import.meta.url)),
      cacheControl: false,
    })
  return app
}
