import { format, parse, parseJSON } from './form.js'

const scalars = ['string', 'boolean', 'integer', 'number', 'foreign']
const lists = ['array', 'set']
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
export const entries = (spec) => (Array.isArray(spec?.fields) ? spec.fields.flatMap(Object.entries) : [])

// Unknown schema extensions stay editable as JSON. Never coerce a value to text
// just because the current gateway knows a type this client does not.
export function unsupportedFields(schema) {
  const result = []
  function visit(spec, path) {
    if (spec.type === 'record') {
      for (const [key, child] of entries(spec)) visit(child, path ? path + '.' + key : key)
    } else if (lists.includes(spec.type)) {
      if (spec.elements) visit(spec.elements, path + '[]')
    } else if (spec.type === 'map') {
      if (spec.keys) visit(spec.keys, path + '.<key>')
      if (spec.values) visit(spec.values, path + '.<value>')
    } else if (![...scalars, 'any', 'json'].includes(spec.type))
      result.push(path + ' (' + spec.type + ')')
  }
  visit({ ...schema, type: 'record' }, '')
  return result
}

export function choices(spec) {
  return Array.isArray(spec.one_of) ? spec.one_of : spec.type === 'boolean' ? [true, false] : null
}
const showsDefault = (spec) => spec.default != null && (spec.required || choices(spec))

let sequence = 0
export function item(spec, value, key = '') {
  return { uid: ++sequence, key, node: draft(spec.type === 'map' ? spec.values : spec.elements, value) }
}

// Keep presence separate from the input text. Expanding a record must not
// materialize absent fields, null records, or gateway defaults in a PATCH.
export function draft(spec, original) {
  const base = { spec, original }
  if (spec.type === 'record' && entries(spec).length && (original == null || object(original))) {
    return {
      ...base,
      kind: 'record',
      children: Object.fromEntries(
        entries(spec).map(([name, child]) => [
          name,
          draft(child, original && Object.hasOwn(original, name) ? original[name] : undefined),
        ]),
      ),
    }
  }
  if (
    lists.includes(spec.type) &&
    spec.elements?.type &&
    (original == null || Array.isArray(original))
  ) {
    return { ...base, kind: 'list', items: (original ?? []).map((value) => item(spec, value)) }
  }
  if (spec.type === 'map' && spec.values?.type && (original == null || object(original))) {
    return {
      ...base,
      kind: 'map',
      items: Object.entries(original ?? {}).map(([k, v]) => item(spec, v, k)),
    }
  }
  if (
    !scalars.includes(spec.type) ||
    (spec.type === 'foreign' && original != null && !original.id) ||
    (spec.type !== 'foreign' && original != null && typeof original === 'object')
  ) {
    const text = original === undefined ? '' : JSON.stringify(original, null, 2)
    return { ...base, kind: 'json', text, initial: text }
  }
  const text = format(original, spec)
  return { ...base, kind: 'scalar', text, initial: text }
}

export function read(node, path = '') {
  const { kind, spec, original } = node
  if (node.cleared) return null
  if (kind === 'record') {
    let result = original
    for (const [key, child] of Object.entries(node.children)) {
      const value = read(child, path ? path + '.' + key : key)
      if (value === child.original) continue
      if (result === original) result = { ...original }
      Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true })
    }
    return result
  }
  if (node.items) {
    const keys = new Set()
    const values = node.items.map(({ key, node: child }, i) => {
      const location = path + '.' + i
      if (kind === 'map') {
        if (!key.trim() || keys.has(key))
          throw problem('map-key:' + location, 'Enter a unique non-empty key')
        keys.add(key)
      }
      let value = read(child, location)
      if (value === null && child.spec.type === 'string' && child.original !== null && child.text === '')
        value = ''
      if (value === undefined) {
        if (child.kind === 'record') value = {}
        else if (child.kind === 'list') value = []
        else if (child.kind === 'map') value = {}
        else if (child.spec.type === 'string') value = ''
        else throw problem(location, 'Enter a value or remove this item')
      }
      return kind === 'map' ? [key, value] : value
    })
    if (!values.length && original == null && !node.edited) return original
    const result = kind === 'map' ? Object.fromEntries(values) : values
    return JSON.stringify(result) === JSON.stringify(original) ? original : result
  }
  if (node.text === node.initial) return original
  // An emptied control shows the default. Kong would store or reject a null instead.
  if (kind === 'scalar' && node.text === '' && showsDefault(spec)) return spec.default
  try {
    if (kind === 'json') return node.text.trim() ? parseJSON(node.text) : null
    if (spec.one_of && node.text !== '') {
      const choice = spec.one_of.find((value) => String(value) === node.text)
      if (choice !== undefined) return choice
    }
    return parse(node.text, spec)
  } catch {
    throw problem(path, kind === 'json' ? 'Check the JSON' : 'Check the ' + spec.type)
  }
}

function problem(path, message) {
  return Object.assign(new Error(message + ' in ' + path), { path })
}

// Maps use arbitrary (possibly dotted) keys in errors and numeric row IDs in the form.
export function controlPath(root, error) {
  let path = error.path
  let node = root
  let prefix = ''
  for (const map of error.maps ?? []) {
    const remainder = map.path.slice(prefix.length).replace(/^\./, '')
    if (remainder)
      for (const part of remainder.split('.')) node = node?.children?.[part] ?? node?.items?.[part]?.node
    const index = node?.items?.findIndex((item) => item.key === map.key)
    if (index == null || index < 0) return error.path
    const keyPath = map.path + '.' + map.key
    const target = path.slice(0, path.length - (error.path.length - map.path.length)) + '.' + index
    if (map.isKey) return 'map-key:' + target
    path = target + error.path.slice(keyPath.length)
    node = node.items[index].node
    prefix = keyPath
  }
  return path
}
