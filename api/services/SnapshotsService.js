// Port of Konga's snapshot service. Keep targets nested under upstreams and
// leave credentials out of the export. Some credential values are one-way hashes.
import { identity } from '../entities.js'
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

async function all(api, path) {
  const rows = [],
    seen = new Set()
  let offset = ''
  do {
    if (seen.has(offset)) throw new Error('Repeated pagination cursor for ' + path)
    seen.add(offset)
    const query = new URLSearchParams({ size: '100' })
    if (offset) query.set('offset', offset)
    const page = await api(path + '?' + query)
    rows.push(...page.data)
    offset = page.offset
  } while (offset)
  return rows
}

async function batch(items, task) {
  const queue = items.values()
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (const item of queue) await task(item)
    }),
  )
}

export async function snapshot(api, node, version) {
  const data = {}
  await batch(order, async (key) => {
    data[key] = await all(api, key)
  })
  await batch(data.upstreams, async (upstream) => {
    upstream.targets = await all(api, 'upstreams/' + upstream.id + '/targets')
  })
  return {
    format: 'konga-reborn/1',
    created_at: new Date().toISOString(),
    kong_node_name: node.name,
    kong_version: version,
    data,
  }
}

// Plan before the first write. The file can supply entity bodies, never a request path.
export function plan(file) {
  if (file?.format !== 'konga-reborn/1' || !file.data)
    throw new Error('Choose a Konga Reborn v1 snapshot')
  const actions = []
  function add(path, entity) {
    if (!identity.test(entity?.id)) throw new Error('Invalid ID in ' + path)
    const body = { ...entity }
    for (const name of ['updated_at', 'created_at', 'username_lower', 'cert_digest']) delete body[name]
    if (path === 'certificates') delete body.snis
    if (path === 'upstreams') delete body.targets
    if (path.endsWith('/targets')) delete body.upstream
    actions.push([path, body])
  }
  for (const key of order) {
    if (!Array.isArray(file.data[key])) throw new Error('Missing collection ' + key)
    for (const row of file.data[key]) {
      add(key, row)
      if (key === 'upstreams') {
        if (!Array.isArray(row.targets)) throw new Error('Missing targets for ' + row.id)
        for (const target of row.targets) add('upstreams/' + row.id + '/targets', target)
      }
    }
  }
  return actions
}

export async function restore(api, actions, progress = () => {}) {
  let count = 0
  for (const [path, body] of actions) {
    try {
      await api(path, 'POST', body)
    } catch (e) {
      throw new Error('Stopped at ' + path + ' after ' + count + ' successful writes. ' + e.message)
    }
    progress(++count)
  }
}
