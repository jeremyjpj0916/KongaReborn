export const generated = ['id', 'created_at', 'updated_at', 'username_lower', 'cert_digest']
export function fields(schema) {
  return (schema?.fields ?? []).flatMap(Object.entries).filter(([key]) => !generated.includes(key))
}
export function format(value, spec) {
  if (value == null) return ''
  if (spec.type === 'foreign') return value.id
  if (simpleList(spec)) return value.join(', ')
  return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value)
}
export function simpleList(spec) {
  return ['set', 'array'].includes(spec.type) && spec.elements?.type === 'string'
}
export function parse(value, spec) {
  if (value === '') return null
  if (spec.type === 'foreign') return { id: value.trim() }
  if (simpleList(spec))
    return value
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
  if (['record', 'array', 'map', 'set', 'boolean', 'integer', 'number'].includes(spec.type))
    return JSON.parse(value)
  return value
}
export function delta(row, updated) {
  const result = {}
  for (const [key, value] of Object.entries(updated)) {
    if (generated.includes(key)) continue
    if (!row || JSON.stringify(row[key]) !== JSON.stringify(value)) result[key] = value
  }
  return result
}
