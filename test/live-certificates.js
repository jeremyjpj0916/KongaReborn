import { execFileSync } from 'node:child_process'
import { createPublicKey } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function certificates(host) {
  const cwd = mkdtempSync(join(tmpdir(), 'konga-live-'))
  const read = (file) => readFileSync(join(cwd, file), 'utf8')
  const openssl = (...args) => execFileSync('openssl', args, { cwd, stdio: 'ignore' })
  try {
    const request = ['req', '-new', '-newkey', 'rsa:2048', '-nodes']
    openssl(
      ...request,
      '-x509',
      '-days',
      '1',
      '-subj',
      '/CN=Konga live test CA',
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-keyout',
      'ca.key',
      '-out',
      'ca.crt',
    )
    openssl(...request, '-subj', '/CN=' + host, '-keyout', 'leaf.key', '-out', 'leaf.csr')
    writeFileSync(join(cwd, 'leaf.ext'), 'basicConstraints=CA:FALSE\nsubjectAltName=DNS:' + host + '\n')
    openssl(
      'x509',
      '-req',
      '-in',
      'leaf.csr',
      '-CA',
      'ca.crt',
      '-CAkey',
      'ca.key',
      '-set_serial',
      '2',
      '-days',
      '1',
      '-extfile',
      'leaf.ext',
      '-out',
      'leaf.crt',
    )
    const key = read('leaf.key')
    return {
      ca: read('ca.crt'),
      cert: read('leaf.crt'),
      key,
      publicKey: createPublicKey(key).export({ type: 'spki', format: 'pem' }),
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
