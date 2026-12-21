import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Keep the same version string valid for npm, Git tags and Docker tags.
export function checkRelease(pkg, lock, tag) {
  assert.equal(pkg.name, '@jeremyjpj0916/konga-reborn')
  assert.equal(pkg.publishConfig.registry, 'https://npm.pkg.github.com')
  assert.ok(!pkg.private)
  const version = pkg.version
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.(0|[1-9]\d*))?$/)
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
  console.log(checkRelease(read('package.json'), read('package-lock.json'), tag))
}
