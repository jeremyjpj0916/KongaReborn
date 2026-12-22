// Port of Konga's snapshot service. Keep targets nested under upstreams and
// leave credentials out of the export. Some credential values are one-way hashes.
import { identity } from '../entities.js'
import { MAX_WRITE_BYTES } from '../limits.js'
const order = [
  'ca_certificates',
  'certificates',
  'snis',
  'vaults',
  'key-sets',
  'keys',
  'upstreams',
  'consumers',
  'services',
  'routes',
  'plugins',
]

function smallerPage(error, path, size) {
  if (error?.code !== 'PAGE_TOO_LARGE' && !error?.message?.includes('Kong response exceeds 16 MiB'))
    throw error
  if (size === 1)
    throw new Error('A single entry in ' + path + ' exceeds 16 MiB. Reduce its size before exporting.')
  return Math.floor(size / 2)
}

async function collect(api, paths) {
  const queue = paths.values()
  const data = {}
  let failure

  async function worker() {
    try {
      for (const path of queue) {
        const rows = []
        const seen = new Set()
        let size = 100
        let offset = ''
        while (true) {
          if (failure) return
          const query = new URLSearchParams({ size: String(size) })
          if (offset) query.set('offset', offset)
          let page
          try {
            page = await api(path + '?' + query)
          } catch (error) {
            size = smallerPage(error, path, size)
            continue
          }
          rows.push(...page.data)
          offset = page.offset
          if (!offset) break
          if (seen.has(offset)) throw new Error('Repeated pagination cursor for ' + path)
          seen.add(offset)
        }
        data[path] = rows
      }
    } catch (error) {
      failure ??= error instanceof Error ? error : new Error('Snapshot export failed')
    }
  }

  // Wait for in-flight reads to settle before the caller can start another export.
  await Promise.all(Array.from({ length: 4 }, worker))
  if (failure) throw failure
  return data
}

function uuid(id) {
  return typeof id === 'string' && identity.test(id) ? id.toLowerCase() : null
}

function targetPath(upstream) {
  if (!uuid(upstream?.id)) throw new Error('Invalid ID in upstreams')
  return 'upstreams/' + upstream.id + '/targets'
}

export async function snapshot(api, node, version) {
  const data = await collect(api, order)
  const targets = await collect(api, data.upstreams.map(targetPath))
  for (const upstream of data.upstreams) upstream.targets = targets[targetPath(upstream)]
  return {
    format: 'konga-reborn/1',
    created_at: new Date().toISOString(),
    kong_node_name: node.name,
    kong_workspace: node.workspace || '',
    kong_version: version,
    data,
  }
}

// Only check relationships covered by this format. Plugin configuration, vault
// references and Enterprise-only dependencies can refer to external resources.
const references = {
  snis: { certificate: 'certificates' },
  keys: { set: 'key-sets' },
  upstreams: { client_certificate: 'certificates' },
  services: { client_certificate: 'certificates' },
  routes: { service: 'services' },
  plugins: { service: 'services', route: 'routes', consumer: 'consumers' },
}

// Plan before the first write. The file can supply entity bodies, never a request path.
export function plan(file) {
  if (file?.format !== 'konga-reborn/1' || !file.data)
    throw new Error('Choose a Konga Reborn v1 snapshot')
  const actions = []
  const ids = { targets: new Set() }
  const encoder = new TextEncoder()
  function add(key, entity, parent) {
    const path = parent ? targetPath(parent) : key
    const id = uuid(entity?.id)
    if (!id) throw new Error('Invalid ID in ' + path)
    if (ids[key].has(id)) throw new Error('Duplicate ID in ' + path + ' ' + entity.id)
    ids[key].add(id)
    const label = path + ' ' + entity.id
    function check(field, collection, value) {
      if (!ids[collection].has(uuid(value)))
        throw new Error(label + ' has an invalid or missing ' + field + ' reference to ' + collection)
    }
    // Each referenced collection is fully indexed earlier in dependency order.
    for (const [field, collection] of Object.entries(references[key] ?? {})) {
      if (entity[field] != null || key === 'snis') check(field, collection, entity[field]?.id)
    }
    if (key === 'services' && entity.ca_certificates != null) {
      if (!Array.isArray(entity.ca_certificates)) throw new Error(label + ' has invalid ca_certificates')
      for (const ca of entity.ca_certificates) check('ca_certificates', 'ca_certificates', ca)
    }
    if (parent && Object.hasOwn(entity, 'upstream') && uuid(entity.upstream?.id) !== uuid(parent.id))
      throw new Error(label + ' has a conflicting upstream')

    const body = { ...entity }
    for (const name of ['updated_at', 'created_at', 'username_lower', 'cert_digest']) delete body[name]
    if (path === 'certificates') delete body.snis
    if (path === 'upstreams') delete body.targets
    // Kong Enterprise returns this internal field but refuses it in a request.
    if (path === 'consumers') delete body.type
    if (parent) delete body.upstream
    if (encoder.encode(JSON.stringify(body)).byteLength > MAX_WRITE_BYTES)
      throw new Error(label + ' exceeds the 1 MiB write limit')
    actions.push([path, body])
  }
  for (const key of order) {
    if (!Array.isArray(file.data[key])) throw new Error('Missing collection ' + key)
    ids[key] = new Set()
    for (const row of file.data[key]) {
      add(key, row)
      if (key === 'upstreams') {
        if (!Array.isArray(row.targets)) throw new Error('Missing targets for ' + row.id)
        for (const target of row.targets) add('targets', target, row)
      }
    }
  }
  return actions
}

export async function restore(api, actions, progress = () => {}) {
  let count = 0
  for (const [path, body] of actions) {
    try {
      const created = await api(path, 'POST', body)
      const id = uuid(created?.id)
      if (!id || id !== uuid(body.id))
        throw new Error(
          'Kong did not confirm the requested UUID. Check the destination before retrying.',
        )
    } catch (e) {
      throw new Error(
        'Stopped at ' + path + ' ' + body.id + ' after ' + count + ' successful writes. ' + e.message,
      )
    }
    progress(++count)
  }
}
