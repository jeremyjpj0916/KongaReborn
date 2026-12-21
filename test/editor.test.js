import test from 'node:test'
import assert from 'node:assert/strict'
import { delta, format, parse, parseJSON } from '../web/form.js'

test('string collections preserve element boundaries and still accept simple lists', () => {
  for (const type of ['array', 'set']) {
    const spec = { type, elements: { type: 'string' } }
    assert.deepEqual(parse('one, two', spec), ['one', 'two'])
    for (const items of [[], [''], ['[literal]'], [' a ', 'b\nc'], ['one,two', 'three']]) {
      const text = format(items, spec)
      assert.deepEqual(parse(text, spec), items)
      assert.deepEqual(parse(JSON.stringify([...JSON.parse(text), 'four']), spec), [...items, 'four'])
    }
    assert.throws(() => parse('["one,two",', spec))
    assert.throws(() => parse('[42]', spec))
  }
})

test('numbers distinguish intentional clearing from invalid input and overflow', () => {
  for (const type of ['integer', 'number']) {
    assert.equal(parse('', { type }), null)
    assert.equal(parse('0', { type }), 0)
    assert.equal(parse('2e3', { type }), 2000)
    for (const text of ['1e', '-', ' ', '1e999', 'null', 'false'])
      assert.throws(() => parse(text, { type }))
  }
  assert.equal(parse('.5', { type: 'number' }), 0.5)
  assert.throws(() => parse('1.5', { type: 'integer' }))
  assert.throws(() => parseJSON('{"config":{"minute":1e999}}'))
})

test('plugin patches keep config presence and include only changed settings', () => {
  const config = { minute: 10, limits: { id: 1, hour: 20 }, tags: ['a', 'b'] }
  const row = { name: 'rate-limiting', enabled: true, config }
  for (const edit of [{ enabled: false }, { config: null }, { config: {} }])
    assert.deepEqual(delta(row, edit), edit)
  assert.deepEqual(delta(row, { config: { minute: 10 } }), {})
  assert.deepEqual(delta(row, { config: { ...config, limits: { id: 2, hour: 20 } } }), {
    config: { limits: { id: 2 } },
  })
  assert.deepEqual(delta(row, { config: { ...config, minute: null, tags: ['a'] } }), {
    config: { minute: null, tags: ['a'] },
  })
  assert.deepEqual(delta({ config: null }, { config: {} }), { config: {} })
  assert.deepEqual(delta(null, row), row)
})
