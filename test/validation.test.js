import test from 'node:test'
import assert from 'node:assert/strict'
import { validate } from '../web/validation.js'

function paths(schema, value, original) {
  return validate(schema, value, original).map(({ path, message }) => {
    assert.match(message, /\S/)
    return path
  })
}

test('validates JSON types, inclusive ranges and strict comparisons without coercion', () => {
  const schema = {
    fields: [
      { host: { type: 'string', required: true } },
      { port: { type: 'integer', between: [1, 65535] } },
      { ratio: { type: 'number', gt: 0 } },
      { enabled: { type: 'boolean', eq: false } },
      { protocol: { type: 'string', one_of: ['http', 'https'] } },
    ],
  }
  const invalid = { port: 65536, ratio: 0, enabled: true, protocol: 'tcp' }
  assert.deepEqual(paths(schema, invalid), ['host', 'port', 'ratio', 'enabled', 'protocol'])
  for (const port of [1, 65535]) {
    const value = { host: 'api', port, ratio: 0.5, enabled: false, protocol: null }
    assert.deepEqual(validate(schema, value), [])
  }
  assert.deepEqual(paths(schema, { host: 0, port: 1.5, enabled: 'false' }), ['host', 'port', 'enabled'])
  assert.deepEqual(paths(schema, { host: null, port: '80', ratio: '1' }), ['host', 'port', 'ratio'])
  assert.deepEqual(paths(schema, []), [''])
})

const config = {
  type: 'record',
  fields: [
    { policy: { type: 'string', default: 'local', required: true } },
    { limit: { type: 'integer', gt: 0 } },
    { redis: { type: 'record', default: {}, fields: [{ host: { type: 'string' } }] } },
  ],
  entity_checks: [
    {
      conditional: {
        if_field: 'policy',
        if_match: { one_of: ['redis', 'cluster'] },
        then_field: 'redis.host',
        then_match: { required: true, len_min: 2 },
        else_match: { eq: null },
      },
    },
  ],
}
const plugin = { fields: [{ name: { required: true } }, { config }] }

test('defaults select a conditional branch without filling in the payload or schema', () => {
  const value = { name: 'example', config: { redis: { host: 'cache' } } }
  const snapshot = structuredClone({ plugin, value })
  assert.deepEqual(paths(plugin, value), ['config.redis.host'])
  assert.deepEqual(validate(plugin, { name: 'example', config: {} }), [])
  assert.deepEqual(paths(plugin, { name: 'example', config: { policy: null } }), ['config.policy'])
  assert.deepEqual({ plugin, value }, snapshot)
})

test('PATCH rechecks changed targets and newly active dependencies against the merged row', () => {
  const row = { config: { policy: 'redis', redis: { host: 'cache' }, limit: -1 } }
  const snapshot = structuredClone(row)
  assert.deepEqual(validate(plugin, { config: { policy: 'cluster', limit: -1 } }, row), [])
  assert.deepEqual(paths(plugin, { config: { policy: 'local' } }, row), ['config.redis.host'])
  assert.deepEqual(paths(plugin, { config: { limit: -2 } }, row), ['config.limit'])
  for (const host of [null, 'x']) {
    assert.deepEqual(paths(plugin, { config: { redis: { host } } }, row), ['config.redis.host'])
  }
  const local = { config: { policy: 'local', redis: null } }
  assert.deepEqual(validate(plugin, local, row), [])
  assert.deepEqual(paths(plugin, { config: { policy: 'redis' } }, local), ['config.redis.host'])
  assert.deepEqual(row, snapshot)
})

test('PATCH ignores unrelated legacy errors and omitted required fields at every depth', () => {
  const row = { config: { policy: 'redis', limit: 0 } }
  assert.deepEqual(validate(plugin, { config: { limit: 1 } }, row), [])
  assert.deepEqual(validate(plugin, { name: 'new' }, { config: {} }), [])
  assert.deepEqual(paths(plugin, { name: null }, row), ['name'])
  assert.deepEqual(paths(plugin, { config: { policy: null } }, row), ['config.policy'])
})

test('conditional membership reads defaults and replaced sets across dotted paths', () => {
  const protocols = { type: 'set', default: ['https'] }
  const tls = { type: 'record', fields: [{ key: { type: 'string' } }] }
  const schema = {
    fields: [{ protocols }, { tls }],
    entity_checks: [
      {
        conditional: {
          if_field: 'protocols',
          if_match: { contains: 'https' },
          then_field: 'tls.key',
          then_match: { ne: null, len_eq: 4 },
        },
      },
    ],
  }
  assert.deepEqual(paths(schema, {}), ['tls.key'])
  assert.deepEqual(paths(schema, { tls: { key: 'abc' } }), ['tls.key'])
  const row = { protocols: ['https'], tls: { key: 'abcd' } }
  assert.deepEqual(validate(schema, row), [])
  assert.deepEqual(paths(schema, { tls: null }, row), ['tls.key'])
  assert.deepEqual(validate(schema, { protocols: ['http'], tls: null }, row), [])
})

test('map keys, record values, arrays and sets report full paths and UTF-8 byte lengths', () => {
  const tags = { type: 'set', len_min: 1, elements: { type: 'string', len_max: 2 } }
  const values = { type: 'record', fields: [{ tags }] }
  const headers = { type: 'map', keys: { type: 'string', len_min: 2 }, values }
  const schema = { fields: [{ rules: { type: 'array', elements: headers, len_max: 2 } }] }
  const rules = [{ x: { tags: [] } }, { ok: { tags: ['é', 'é', 'abc', 0] } }]
  assert.deepEqual(paths(schema, { rules }), [
    'rules.0.x',
    'rules.0.x.tags',
    'rules.1.ok.tags.1',
    'rules.1.ok.tags.2',
    'rules.1.ok.tags.3',
  ])
  assert.deepEqual(paths(schema, { rules: [[], { ok: [] }, {}] }), ['rules', 'rules.0', 'rules.1.ok'])
  assert.deepEqual(paths(schema, { rules: {} }), ['rules'])
  assert.deepEqual(paths(schema, { rules: [{ ok: { tags: {} } }] }), ['rules.0.ok.tags'])
})

test('PATCH replaces maps and array elements and checks new records', () => {
  const item = { type: 'record', fields: [{ id: { required: true } }, { weight: { gt: 0 } }] }
  const fields = [{ list: { type: 'array', elements: item } }, { map: { type: 'map', values: item } }]
  const row = { list: [{ weight: -1 }, { id: 2 }], map: { old: { id: 1 } } }
  const edit = { list: [{ weight: -1 }, { weight: 2 }], map: { old: { weight: 1 }, new: {} } }
  assert.deepEqual(paths({ fields }, edit, row), ['list.1.id', 'map.old.id', 'map.new.id'])
})

test('entity groups count false and zero, skip empty collections and compare distinct values', () => {
  const group = (rule) => ({ fields: [], entity_checks: [{ [rule]: ['a', 'b'] }] })
  const both = { a: false, b: 0 }
  const empty = { a: [], b: null }
  assert.deepEqual(paths(group('at_least_one_of'), empty), [''])
  assert.deepEqual(paths(group('at_least_one_of'), both), [])
  assert.deepEqual(paths(group('mutually_exclusive'), both), [''])
  assert.deepEqual(paths(group('mutually_exclusive'), empty), [])
  assert.deepEqual(paths(group('only_one_of'), empty), [''])
  assert.deepEqual(paths(group('only_one_of'), both), [''])
  assert.deepEqual(paths(group('only_one_of'), { a: false }), [])
  assert.deepEqual(paths(group('distinct'), both), [])
  assert.deepEqual(paths(group('distinct'), { a: null, b: null }), [])
  assert.deepEqual(paths(group('distinct'), { a: { id: 1 }, b: { id: 1 } }), [''])
})

test('nested group checks account for defaults and only run for relevant changes', () => {
  const settings = {
    type: 'record',
    fields: [{ a: { default: false } }, { b: {} }],
    entity_checks: [{ only_one_of: ['a', 'b'] }],
  }
  const schema = { fields: [{ settings }] }
  assert.deepEqual(paths(schema, { settings: { b: 1 } }), ['settings'])
  const row = { settings: { a: true, b: null } }
  assert.deepEqual(paths(schema, { settings: { a: null } }, row), ['settings'])
  assert.deepEqual(paths(schema, { settings: { b: 2 } }, row), ['settings'])
  assert.deepEqual(paths(schema, { settings: { a: null, b: 2 } }, row), [])
  assert.deepEqual(paths(schema, { settings: { x: 3 } }, { settings: { a: null } }), [])
})

test('leaves auto fields, Lua patterns and unsupported conditional predicates to Kong', () => {
  const schema = {
    fields: [
      { id: { auto: true, type: 'integer', required: true } },
      { name: { type: 'string', match: '%a+', custom_validator: true } },
    ],
    entity_checks: [
      { at_least_one_of: ['id', 'other'] },
      { unknown: ['name'] },
      {
        conditional: {
          if_field: 'name',
          if_match: { match: '%d+' },
          then_field: 'target',
          then_match: { required: true },
          else_match: { required: true },
        },
      },
    ],
  }
  assert.deepEqual(validate(schema, { name: '123' }), [])
  assert.deepEqual(validate(schema, { name: '123', id: 'generated' }), [])
})

test('validates exact conditional matches and required fields on renamed maps', () => {
  const schema = {
    fields: [
      { mode: { type: 'string' } },
      { header: { type: 'string' } },
      { names: { type: 'map', len_min: 1, len_max: 1, values: { type: 'string' } } },
    ],
    entity_checks: [
      {
        conditional: {
          if_field: 'mode',
          if_match: { match: '^header$' },
          then_field: 'header',
          then_match: { required: true },
        },
      },
    ],
  }
  assert.deepEqual(paths(schema, { mode: 'header' }), ['header'])
  const row = { names: { previous: 'abc' } }
  assert.deepEqual(paths(schema, { names: { next: 'abc' } }, row), [])
  assert.deepEqual(paths(schema, { names: {} }, row), ['names'])
})

test('Kong expands a required record before evaluating child defaults and conditional rules', () => {
  const schema = {
    fields: [
      {
        config: {
          type: 'record',
          fields: [
            { policy: { type: 'string', default: 'local' } },
            {
              redis: {
                type: 'record',
                required: true,
                fields: [
                  { host: { type: 'string' } },
                  { port: { type: 'integer', required: true, default: 6379 } },
                ],
              },
            },
          ],
        },
      },
    ],
    entity_checks: [
      {
        conditional: {
          if_field: 'config.policy',
          if_match: { eq: 'redis' },
          then_field: 'config.redis.host',
          then_match: { required: true },
        },
      },
    ],
  }
  const body = { config: { policy: 'local' } }
  assert.deepEqual(validate(schema, body), [])
  assert.deepEqual(body, { config: { policy: 'local' } })
  assert.deepEqual(paths(schema, { config: { redis: null } }), ['config.redis'])
  assert.deepEqual(paths(schema, { config: { policy: 'redis' } }), ['config.redis.host'])
})
