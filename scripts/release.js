import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const releaseVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.(0|[1-9]\d*))?$/

// Compare only versions that share a mutable registry channel. Check the
// current tags after entering the publish queue, including on job retries.
export function checkOrder(version, tags) {
  function parts(match) {
    const [, major, minor, patch, stage, iteration] = match
    return [BigInt(major), BigInt(minor), BigInt(patch), stage, BigInt(iteration ?? 0)]
  }
  const current = parts(version.match(releaseVersion))
  for (const tag of tags) {
    if (!tag.startsWith('v')) continue
    const match = tag.slice(1).match(releaseVersion)
    if (!match || Boolean(match[4]) !== Boolean(current[3])) continue
    const other = parts(match)
    const index = current.findIndex((part, i) => part !== other[i])
    if (index >= 0 && other[index] > current[index])
      throw new Error('A newer release tag already exists on main: ' + tag)
  }
}

// Keep the same version string valid for npm, Git tags and Docker tags.
export function checkRelease(pkg, lock, tag) {
  assert.equal(pkg.name, '@jeremyjpj0916/konga-reborn')
  assert.equal(pkg.publishConfig.registry, 'https://npm.pkg.github.com')
  assert.ok(!pkg.private)
  const version = pkg.version
  assert.match(version, releaseVersion)
  assert.ok(version.length <= 128)
  for (const entry of [lock, lock.packages['']]) {
    assert.equal(entry.name, pkg.name)
    assert.equal(entry.version, version)
  }
  if (tag !== undefined) assert.equal(tag, 'v' + version)
  return version.includes('-') ? 'next' : 'latest'
}

if (import.meta.main) {
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
  const tag = process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : undefined
  const pkg = read('package.json')
  const channel = checkRelease(pkg, read('package-lock.json'), tag)
  if (process.argv.includes('--verify-order')) {
    assert.ok(tag, 'Publication requires a tag')
    const tags = execFileSync('git', ['tag', '--merged', 'origin/main', '--list', 'v*'], {
      encoding: 'utf8',
    })
    checkOrder(pkg.version, tags.split('\n'))
  }
  console.log(channel)
}
