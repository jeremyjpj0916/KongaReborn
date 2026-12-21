// Konga's nodeInfo, nodeStatus, headers and listAllCb now share one per-node transport.
export class GatewayError extends Error {
  constructor(status, message, fields) {
    super(message)
    this.status = status
    this.fields = fields
  }
}

async function readBody(response) {
  if (response.status === 204) return null
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 16 * 1024 * 1024)
      throw new GatewayError(502, 'Kong response exceeds 16 MiB. Use a smaller page.')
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
  constructor(node, transport = fetch) {
    this.node = node
    this.transport = transport
  }

  async request(endpoint, method = 'GET', body) {
    const { headers, url, workspace } = this.node
    const global = endpoint === '/' || endpoint === '/status'
    const prefix = workspace && !global ? '/' + workspace : ''
    try {
      const response = await this.transport(url + prefix + endpoint, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await readBody(response)
      if (!response.ok)
        throw new GatewayError(
          response.status,
          data?.message || 'Kong rejected this request',
          data?.fields,
        )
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

  async get(endpoint, ttl = 0) {
    const cached = this.#cache.get(endpoint)
    if (cached?.until > Date.now()) return cached.value
    if (this.#pending.has(endpoint)) return this.#pending.get(endpoint)
    const read = this.request(endpoint).then(({ data }) => data)
    this.#pending.set(endpoint, read)
    try {
      const value = await read
      // An intervening write can invalidate a read while it is still in flight.
      if (ttl && this.#pending.get(endpoint) === read) {
        if (this.#cache.size >= 128) this.#cache.delete(this.#cache.keys().next().value)
        this.#cache.set(endpoint, { value, until: Date.now() + ttl })
      }
      return value
    } finally {
      if (this.#pending.get(endpoint) === read) this.#pending.delete(endpoint)
    }
  }

  async info() {
    const info = await this.get('/', 30000)
    if (!/^3\.\d+\.\d+/.test(info?.version))
      throw new GatewayError(502, 'This console requires the Kong Gateway 3.x Admin API')
    const { database, role, router_flavor } = info.configuration ?? {}
    const available = info.plugins?.available_on_server
    return {
      version: info.version,
      edition: info.edition || 'community',
      hostname: info.hostname,
      database,
      role,
      router_flavor,
      readOnly: this.node.readOnly || database === 'off' || role === 'data_plane',
      plugins: Array.isArray(available) ? available : Object.keys(available ?? {}),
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
