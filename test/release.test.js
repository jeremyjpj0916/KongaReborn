import test from 'node:test'
import assert from 'node:assert/strict'
import { checkOrder, checkRelease } from '../scripts/release.js'
import pkg from '../package.json' with { type: 'json' }
import lock from '../package-lock.json' with { type: 'json' }

test('publish only exact version tags and keep prereleases off latest', () => {
  const version = (version, tag) => {
    const data = { ...pkg, version }
    return checkRelease(data, { ...data, packages: { '': data } }, tag)
  }
  assert.equal(version('1.0.0', 'v1.0.0'), 'latest')
  for (const label of ['alpha', 'beta', 'rc']) {
    assert.equal(version('1.0.0-' + label + '.1', 'v1.0.0-' + label + '.1'), 'next')
  }
  for (const tag of ['v1.0.1', '1.0.0', 'v1.0.0-beta.1', 'v1.0.0+build']) {
    assert.throws(() => version('1.0.0', tag))
  }
  assert.throws(() => version('01.0.0', 'v01.0.0'))
  assert.throws(() => checkRelease(pkg, { ...lock, version: '0.0.0' }))
  assert.throws(() => checkRelease({ ...pkg, private: true }, lock))
})

test('publishing an older tag cannot move a registry channel backwards', () => {
  const tags = ['v1.0.9', 'v1.0.10', 'v1.1.0-beta.10', 'v2.0.0-alpha.1', 'vNext']
  checkOrder('1.0.10', tags)
  checkOrder('2.0.0-beta.1', tags)
  checkOrder('2.0.0-rc.1', [...tags, 'v2.0.0-beta.2', 'v3.0.0'])
  assert.throws(() => checkOrder('1.0.9', tags), /v1.0.10/)
  assert.throws(() => checkOrder('1.1.0-beta.9', tags), /v1.1.0-beta.10/)
  assert.throws(() => checkOrder('2.0.0-alpha.10', ['v2.0.0-beta.1']), /v2.0.0-beta.1/)
})
