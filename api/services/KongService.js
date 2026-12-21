import { isCreation } from '../entities.js'

// Konga's nodeInfo, nodeStatus, headers and listAllCb now share one per-node transport.
export class GatewayError extends Error {
  constructor(status, message, fields, code) {
    super(message)
    this.status = status
    this.fields = fields
    this.code = code
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isText(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function validPluginList(names) {
  return names === undefined || (Array.isArray(names) && names.every(isText))
}

function availablePlugins(info) {
  const available = info.plugins?.available_on_server
  return Array.isArray(available) ? available : Object.keys(available ?? {})
}

function validateInfo(info) {
  if (!isText(info?.version) || !/^3\.\d+\.\d+(?:\.\d+)*(?:[-+][\w.+-]+)?$/.test(info.version))
    throw new GatewayError(502, 'This console requires the Kong Gateway 3.x Admin API')
  const { configuration, plugins, edition, hostname } = info
  const available = plugins?.available_on_server
  const enabled = plugins?.enabled_in_cluster
  if (
    !isText(configuration?.database) ||
    ![configuration.role, configuration.router_flavor, edition, hostname].every(
      (value) => value == null || isText(value),
    ) ||
    (plugins !== undefined && !isObject(plugins)) ||
    !validPluginList(isObject(available) ? Object.keys(available) : available) ||
    !validPluginList(enabled)
  )
    throw new GatewayError(502, 'Invalid Kong gateway metadata')
}

function validFields(fields) {
  return (
    Array.isArray(fields) &&
    fields.every(
      (entry) =>
        isObject(entry) &&
        Object.keys(entry).length > 0 &&
        Object.entries(entry).every(([key, spec]) => isText(key) && isText(spec?.type)),
    )
  )
}

function validateSchema(endpoint, schema) {
  if (!validFields(schema?.fields) || !schema.fields.length)
    throw new GatewayError(502, 'Invalid Kong schema')
  if (endpoint.startsWith('/schemas/plugins/')) {
    const config = schema.fields.find((field) => field.config)?.config
    if (config?.type !== 'record' || !validFields(config.fields))
      throw new GatewayError(502, 'Invalid Kong plugin configuration schema')
  }
}

async function readBody(response) {
  if (response.status === 204 || response.body === null) return null
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 16 * 1024 * 1024)
      throw new GatewayError(
        502,
        'Kong response exceeds 16 MiB. Use a smaller page.',
        undefined,
        'PAGE_TOO_LARGE',
      )
    chunks.push(chunk)
  }
  if (!size && response.ok) return null
  try {
    return JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    throw new GatewayError(response.ok ? 502 : response.status, 'Expected JSON from the Kong Admin API')
  }
}

export class KongService {
  #pending = new Map()
  #cache = new Map()
  #schemaKey
  constructor(node, transport = fetch) {
    this.node = node
    this.transport = transport
  }

  async request(endpoint, method = 'GET', body) {
    const { headers, url, workspace } = this.node
    const global = endpoint === '/' || endpoint === '/status'
    const prefix = workspace && !global ? '/' + workspace : ''
    try {
      const requestHeaders = this.node.sign
        ? { ...headers, Authorization: 'Bearer ' + (await this.node.sign()) }
        : headers
      const destination =
        endpoint === '/' && this.node.rootUrl ? this.node.rootUrl : url + prefix + endpoint
      const response = await this.transport(destination, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers:
          body === undefined
            ? requestHeaders
            : { ...requestHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await readBody(response)
      if (!response.ok)
        throw new GatewayError(
          response.status,
          isText(data?.message) ? data.message : 'Kong rejected this request',
          data?.fields,
        )
      if (method === 'POST' && !isCreation(response.status, data, body?.id))
        throw new GatewayError(502, 'Invalid Kong creation response')
      return { status: response.status, data }
    } catch (error) {
      if (error instanceof GatewayError) throw error
      if (error.name === 'TimeoutError')
        throw new GatewayError(504, 'Kong did not respond within 12 seconds')
      throw new GatewayError(
        502,
        'Cannot reach the Kong Admin API. Check the node URL and TLS settings.',
      )
    }
  }

  #updateSchemaKey(info) {
    // Keep the last successful key across metadata expiry, forced refreshes and plugin writes.
    const key = JSON.stringify([
      info.version,
      info.edition ?? 'community',
      info.configuration.router_flavor,
      [...new Set(availablePlugins(info))].sort(),
      [...new Set(info.plugins?.enabled_in_cluster)].sort(),
    ])
    if (this.#schemaKey !== undefined && this.#schemaKey !== key) {
      for (const entries of [this.#cache, this.#pending]) {
        for (const path of entries.keys()) {
          if (path.startsWith('/schemas/')) entries.delete(path)
        }
      }
    }
    this.#schemaKey = key
  }

  async get(endpoint, ttl = 0) {
    const cached = this.#cache.get(endpoint)
    if (cached?.until > Date.now()) return cached.value
    if (this.#pending.has(endpoint)) return this.#pending.get(endpoint)
    const read = this.request(endpoint).then(({ data }) => {
      if (endpoint === '/') validateInfo(data)
      if (endpoint.startsWith('/schemas/')) validateSchema(endpoint, data)
      return data
    })
    this.#pending.set(endpoint, read)
    try {
      const value = await read
      // A write or metadata change can invalidate a read while it is in flight.
      if (this.#pending.get(endpoint) !== read) return value
      if (endpoint === '/') this.#updateSchemaKey(value)
      if (ttl) {
        if (this.#cache.size >= 128) this.#cache.delete(this.#cache.keys().next().value)
        this.#cache.set(endpoint, { value, until: Date.now() + ttl })
      }
      return value
    } finally {
      if (this.#pending.get(endpoint) === read) this.#pending.delete(endpoint)
    }
  }

  async info(fresh = false) {
    if (fresh) this.#cache.delete('/')
    const info = await this.get('/', 30000)
    const { database, role, router_flavor } = info.configuration
    return {
      version: info.version,
      edition: info.edition || 'community',
      hostname: info.hostname,
      database,
      role,
      router_flavor,
      readOnly: this.node.readOnly || database === 'off' || role === 'data_plane',
      plugins: availablePlugins(info),
      enabled: info.plugins?.enabled_in_cluster ?? [],
    }
  }

  async list(path, query) {
    const params = new URLSearchParams({ size: String(query.size ?? 25) })
    if (query.offset) params.set('offset', query.offset)
    if (query.tags) params.set('tags', query.tags)
    const page = await this.get(path + '?' + params)
    if (!Array.isArray(page?.data)) throw new GatewayError(502, 'Invalid Kong collection response')
    // Extract only the opaque cursor, never follow a URL supplied by the gateway.
    let offset = page.offset || null
    if (!offset && page.next && URL.canParse(page.next, this.node.url))
      offset = new URL(page.next, this.node.url).searchParams.get('offset')
    if ((page.next && !offset) || (offset && (typeof offset !== 'string' || offset === query.offset)))
      throw new GatewayError(502, 'Invalid Kong pagination cursor')
    return { data: page.data, offset }
  }

  async write(path, method, body) {
    if ((await this.info()).readOnly) throw new GatewayError(403, 'Gateway is read-only')
    try {
      return await this.request(path, method, body)
    } finally {
      // Entity lists are never cached. Drop in-flight reads and refresh plugin
      // inventory after a plugin change without refetching schemas on each write.
      this.#pending.clear()
      if (path.split('/').includes('plugins')) this.#cache.delete('/')
    }
  }
}
