export const generated = ['id', 'created_at', 'updated_at', 'username_lower', 'cert_digest']
export function fields(schema) {
  return (schema?.fields ?? []).flatMap(Object.entries).filter(([key]) => !generated.includes(key))
}
export function format(value, spec) {
  if (value == null) return ''
  if (spec.type === 'foreign') return value.id
  if (simpleList(spec) && Array.isArray(value)) {
    // Keep the shorthand only when splitting and trimming would be lossless.
    if (
      value.length &&
      value.every(
        (item) => typeof item === 'string' && item && item === item.trim() && !/[,\r\n]/.test(item),
      ) &&
      !value[0].startsWith('[')
    )
      return value.join(', ')
    return JSON.stringify(value)
  }
  return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value)
}
export function simpleList(spec) {
  return ['set', 'array'].includes(spec.type) && spec.elements?.type === 'string'
}
export function parseJSON(value) {
  return JSON.parse(value, (_, item) => {
    if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('Number out of range')
    return item
  })
}
export function parse(value, spec) {
  if (value === '') return null
  if (spec.type === 'foreign') return { id: value.trim() }
  if (simpleList(spec)) {
    if (value.trimStart().startsWith('[')) {
      const items = parseJSON(value)
      if (!Array.isArray(items) || !items.every((item) => typeof item === 'string'))
        throw new Error('Expected a JSON array of strings')
      return items
    }
    return value
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
  }
  if (['integer', 'number'].includes(spec.type)) {
    const number = Number(value)
    if (
      !/^-?(?:\d+|\d*\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ||
      !Number.isFinite(number) ||
      (spec.type === 'integer' && !Number.isInteger(number))
    )
      throw new Error('Invalid ' + spec.type)
    return number
  }
  if (['record', 'array', 'map', 'set', 'boolean'].includes(spec.type)) return parseJSON(value)
  return value
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Omission leaves a setting alone. Arrays, explicit null and empty objects are values.
function configDelta(before, after, spec) {
  // Maps, unlike records, have user-defined keys. Include removals and renames
  // by submitting the complete map.
  if (spec && (spec.type !== 'record' || spec.abstract))
    return JSON.stringify(before) === JSON.stringify(after) ? undefined : after
  if (!isRecord(before) || !isRecord(after) || !Object.keys(after).length)
    return JSON.stringify(before) === JSON.stringify(after) ? undefined : after
  const changes = Object.fromEntries(
    Object.entries(after)
      .map(([key, value]) => [
        key,
        configDelta(before[key], value, spec?.fields?.find((field) => Object.hasOwn(field, key))?.[key]),
      ])
      .filter(([, value]) => value !== undefined),
  )
  return Object.keys(changes).length ? changes : undefined
}

export function delta(row, updated, plugin = true, schema) {
  const result = {}
  for (const [key, value] of Object.entries(updated)) {
    if (generated.includes(key)) continue
    const spec = schema?.fields?.find((field) => Object.hasOwn(field, key))?.[key]
    if (row && ((plugin && key === 'config') || spec?.type === 'record')) {
      const changes = configDelta(row[key], value, spec)
      if (changes !== undefined) result[key] = changes
    } else if (!row || JSON.stringify(row[key]) !== JSON.stringify(value)) result[key] = value
  }
  return result
}
