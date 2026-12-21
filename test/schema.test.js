import test from 'node:test'
import assert from 'node:assert/strict'
import { draft, read, controlPath, unsupportedFields } from '../web/schema.js'
import { validate } from '../web/validation.js'
import { delta } from '../web/form.js'

test('opening and editing a deep optional record preserves presence, defaults and unmodeled values', () => {
  const record = (fields) => ({ type: 'record', fields })
  const leaf = record([{ id: { type: 'string' } }, { enabled: { type: 'boolean', default: true } }])
  const spec = record([{ future: record([{ level: leaf }]) }])
  for (const row of [
    {},
    { future: null },
    { future: {} },
    { future: { level: { extra: 3, id: 'before', enabled: false } } },
  ]) {
    const tree = draft(spec, row)
    assert.strictEqual(read(tree), row)
    tree.children.future.children.level.children.id.text = 'after'
    const result = read(tree)
    assert.deepEqual(result.future.level, { ...row.future?.level, id: 'after' })
    assert.deepEqual(delta(row, result, false, spec), { future: { level: { id: 'after' } } })
  }
})

test('unrecognized gateway fields use lossless JSON with a discoverable type and path', () => {
  const spec = {
    type: 'record',
    fields: [
      {
        items: {
          type: 'array',
          elements: { type: 'map', keys: { type: 'string' }, values: { type: 'future' } },
        },
      },
    ],
  }
  assert.deepEqual(unsupportedFields(spec), ['items[].<value> (future)'])
  const original = { items: [{ key: { a: false, b: null } }] }
  const tree = draft(spec, original)
  const child = tree.children.items.items[0].node.items[0].node
  assert.equal(child.kind, 'json')
  assert.equal(read(tree), original)
  child.text = '{"a":1}'
  assert.deepEqual(read(tree), { items: [{ key: { a: 1 } }] })
  child.text = '{'
  assert.throws(() => read(tree), /items.0.0/)
})

test('map values are replaced as a unit and nested map errors address the correct row', () => {
  const map = (values) => ({ type: 'map', values })
  const spec = { type: 'record', fields: [{ rules: map(map({ type: 'integer', gt: 0 })) }] }
  const original = { rules: { old: { other: 2 }, 'team.a': { x: 1, 'rule.b': 2 } } }
  const tree = draft(spec, original)
  tree.children.rules.items.shift()
  tree.children.rules.items[0].node.items[1].node.text = '0'
  const patch = delta(original, read(tree), false, spec)
  assert.deepEqual(patch, { rules: { 'team.a': { x: 1, 'rule.b': 0 } } })
  const [issue] = validate(spec, patch, original)
  assert.equal(controlPath(tree, issue), 'rules.0.1')
})

test('emptied controls send the default they show and clear other optional values', () => {
  const spec = {
    type: 'record',
    fields: [
      { enabled: { type: 'boolean', required: true, default: true } },
      { port: { type: 'integer', required: true, default: 80 } },
      { policy: { type: 'string', one_of: ['local', 'redis'], default: 'local' } },
      { retries: { type: 'integer', default: 5 } },
      { mode: { type: 'string', one_of: ['a', 'b'] } },
    ],
  }
  const row = { enabled: false, port: 443, policy: 'redis', retries: 2, mode: 'a' }
  const empty = (original) => {
    const tree = draft(spec, original)
    for (const child of Object.values(tree.children)) child.text = ''
    return delta(original, read(tree), false, spec)
  }
  const patch = empty(row)
  assert.deepEqual(patch, { enabled: true, port: 80, policy: 'local', retries: null, mode: null })
  assert.deepEqual(validate(spec, patch, row), [])
  // Untouched empty controls stay out of the write, including a stored null.
  assert.deepEqual(empty({}), {})
  assert.deepEqual(empty({ ...row, policy: null }).policy, undefined)
})
