const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const own = (value, key) => (value != null && Object.hasOwn(value, key) ? value[key] : undefined)
const join = (path, key) => (path ? path + '.' + key : String(key))

function fields(spec) {
  return Array.isArray(spec.fields) ? spec.fields.filter(record).flatMap(Object.entries) : []
}

function equal(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => equal(a[key], own(b, key)))
}

function duplicateChecker() {
  const scalars = new Set()
  const objects = []
  return (value) => {
    if (value !== null && typeof value === 'object') {
      if (objects.some((item) => equal(item, value))) return true
      objects.push(value)
    } else {
      if (scalars.has(value)) return true
      scalars.add(value)
    }
    return false
  }
}

// Only omitted fields inherit a value. Array elements are complete replacements,
// even when the element schema describes a record.
function effective(spec, input, original) {
  let value = input === undefined ? original : input
  if (value === undefined && spec.default != null) value = spec.default
  // Kong expands omitted required records on insert and fills child defaults.
  // Preserve explicit nulls and never add these implicit values to a write.
  if (
    value === undefined &&
    spec.type === 'record' &&
    spec.required &&
    !spec.abstract &&
    Array.isArray(spec.fields)
  )
    value = {}
  if (spec.auto || value == null) return value
  if (Array.isArray(value) && record(spec.elements))
    return value.map((item) => effective(spec.elements, item))
  if (!record(value)) return value

  // Records merge by field in Kong. A supplied map replaces all old entries.
  const previous = spec.type !== 'map' && record(original) ? original : {}
  const result = Object.assign(Object.create(null), previous, value)
  const entries =
    spec.type === 'map' ? Object.keys(result).map((key) => [key, spec.values]) : fields(spec)
  for (const [key, child] of entries) {
    if (!record(child)) continue
    const item = effective(child, own(value, key), own(previous, key))
    if (item !== undefined) result[key] = item
  }
  return result
}

function length(value) {
  if (typeof value === 'string') return new TextEncoder().encode(value).length
  if (Array.isArray(value)) return value.length
  if (record(value)) return Object.keys(value).length
}

const types = {
  string: (value) => typeof value === 'string',
  boolean: (value) => typeof value === 'boolean',
  number: Number.isFinite,
  integer: Number.isInteger,
  array: Array.isArray,
  set: Array.isArray,
  map: record,
  record,
  foreign: (value) => record(value) || typeof value === 'string',
}

function failure(spec, value) {
  if (value == null) {
    if (spec.required === true || spec.ne === null) return 'Required'
    return
  }
  const accepts = own(types, spec.type)
  if (accepts && !accepts(value)) return 'Expected ' + spec.type
  if (Object.hasOwn(spec, 'eq') && !equal(value, spec.eq)) return 'Must equal ' + JSON.stringify(spec.eq)
  if (Object.hasOwn(spec, 'ne') && equal(value, spec.ne))
    return 'Must differ from ' + JSON.stringify(spec.ne)
  // Only exact literal Lua matches are portable to the browser.
  if (literal(spec.match) && value !== spec.match.slice(1, -1))
    return 'Must equal ' + spec.match.slice(1, -1)
  if (Array.isArray(spec.one_of) && !spec.one_of.some((option) => equal(value, option)))
    return 'Must be one of ' + spec.one_of.map((option) => JSON.stringify(option)).join(', ')
  if (typeof value === 'number') {
    const range = spec.between
    if (Array.isArray(range) && range.length === 2 && range.every(Number.isFinite)) {
      if (value < range[0] || value > range[1]) return `Must be between ${range[0]} and ${range[1]}`
    }
    if (Number.isFinite(spec.gt) && value <= spec.gt) return 'Must be greater than ' + spec.gt
  }
  if (spec.len_min != null || spec.len_max != null || spec.len_eq != null) {
    const size = length(value)
    if (size != null) {
      if (Number.isFinite(spec.len_min) && size < spec.len_min)
        return 'Minimum length is ' + spec.len_min
      if (Number.isFinite(spec.len_max) && size > spec.len_max)
        return 'Maximum length is ' + spec.len_max
      if (Number.isFinite(spec.len_eq) && size !== spec.len_eq) return 'Length must be ' + spec.len_eq
    }
  }
  if (Array.isArray(value) && Object.hasOwn(spec, 'contains')) {
    if (!value.some((item) => equal(item, spec.contains)))
      return 'Must contain ' + JSON.stringify(spec.contains)
  }
}

const literal = (pattern) => typeof pattern === 'string' && /^\^[a-zA-Z0-9_ ]+\$$/.test(pattern)

// An unknown predicate cannot safely select either branch (including else_match).
const predicates = new Set([
  'type',
  'match',
  'required',
  'eq',
  'ne',
  'one_of',
  'between',
  'gt',
  'len_min',
  'len_max',
  'len_eq',
  'contains',
])

function matches(spec, value) {
  if (!record(spec)) return
  const keys = Object.keys(spec)
  if (!keys.length || keys.some((key) => !predicates.has(key))) return
  if ('match' in spec && !literal(spec.match)) return
  if ('type' in spec && !own(types, spec.type)) return
  if (value == null) return spec.eq === null && !failure(spec, value)
  if (('gt' in spec || 'between' in spec) && typeof value !== 'number') return
  if ('contains' in spec && !Array.isArray(value)) return
  return !failure(spec, value)
}

function present(value) {
  return value != null && length(value) !== 0
}

function groupFailure(rule, values) {
  if (rule === 'distinct') {
    const duplicate = duplicateChecker()
    if (values.some((value) => value != null && duplicate(value))) return 'Values must be distinct for '
    return
  }
  const count = values.filter(present).length
  if (rule === 'at_least_one_of' && !count) return 'Set at least one of '
  if (rule === 'mutually_exclusive' && count > 1) return 'Set at most one of '
  if (rule === 'only_one_of' && count !== 1) return 'Set exactly one of '
}

function usable(spec, name) {
  if (typeof name !== 'string' || !name) return false
  for (const key of name.split('.')) {
    spec = fields(spec).find(([field]) => field === key)?.[1]
    if (!spec) break
    if (spec.auto) return false
  }
  return true
}

function checkEntities(spec, value, before, path, errors) {
  if (!Array.isArray(spec.entity_checks)) return
  const read = (row, name) => name.split('.').reduce(own, row)
  const changed = (name) => !before || !equal(read(value, name), read(before, name))

  for (const [rule, args] of spec.entity_checks.filter(record).flatMap(Object.entries)) {
    if (rule === 'conditional' && record(args)) {
      const { if_field, if_match, then_field, then_match, else_field, else_match } = args
      if (!usable(spec, if_field)) continue
      const condition = matches(if_match, read(value, if_field))
      if (condition === undefined) continue
      const target = condition ? then_field : (else_field ?? then_field)
      const match = condition ? then_match : else_match
      if (!usable(spec, target) || !record(match)) continue
      if (!changed(target) && condition === matches(if_match, read(before, if_field))) continue
      const message = failure(match, read(value, target))
      if (message) errors.push({ path: join(path, target), message })
    } else if (Array.isArray(args) && args.every((name) => usable(spec, name)) && args.some(changed)) {
      const message = groupFailure(
        rule,
        args.map((name) => read(value, name)),
      )
      if (message) errors.push({ path, message: message + args.join(', ') })
    }
  }
}

function visit(spec, value, before, path, errors, patch) {
  if (!record(spec) || spec.auto || (patch && equal(value, before))) return
  const message = failure(spec, value)
  if (message) errors.push({ path, message })
  if (value == null) return
  if (Array.isArray(value)) {
    const unique = spec.type === 'set' || spec.distinct === true
    const duplicate = duplicateChecker()
    value.forEach((item, index) => {
      const child = join(path, index)
      if (unique && duplicate(item)) errors.push({ path: child, message: 'Duplicate value' })
      if (patch && Array.isArray(before) && equal(item, before[index])) return
      visit(spec.elements, item, undefined, child, errors, false)
    })
  } else if (record(value)) {
    const existing = patch && record(before)
    if (spec.type === 'map') {
      for (const [key, item] of Object.entries(value)) {
        const child = join(path, key)
        const start = errors.length
        if (!existing || !Object.hasOwn(before, key))
          visit(spec.keys, key, undefined, child, errors, false)
        const afterKey = errors.length
        if (!existing || !equal(item, own(before, key)))
          visit(spec.values, item, undefined, child, errors, false)
        // Retain the exact map key, including dots, for the UI's row lookup.
        for (let i = start; i < errors.length; i++) {
          const error = errors[i]
          ;(error.maps ??= []).unshift({ path, key, isKey: i < afterKey })
        }
      }
    } else {
      for (const [key, field] of fields(spec))
        visit(field, own(value, key), own(before, key), join(path, key), errors, existing)
      checkEntities(spec, value, existing ? before : undefined, path, errors)
    }
  }
}

export function validate(schema, value, original = undefined) {
  if (!record(schema)) return []
  if (!record(value)) return [{ path: '', message: 'Expected a record' }]
  const errors = []
  const patch = record(original)
  const before = patch ? effective(schema, original) : undefined
  visit(schema, effective(schema, value, original), before, '', errors, patch)
  return errors
}
