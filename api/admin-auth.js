import { createPrivateKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { SignJWT } from 'jose'

// Connection secrets are trusted server configuration. Only the method label is public.
function required(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing or invalid ' + field)
  return value
}
function header(value, field) {
  if (!/^[\x20-\x7e]+$/.test(required(value, field)) || value.trim() !== value)
    throw new Error('Invalid header value for ' + field)
  return value
}

function signingKey(node, algorithm) {
  if (node.jwt_secret_file && node.jwt_secret)
    throw new Error('Specify only one of jwt_secret or jwt_secret_file')
  let secret = node.jwt_secret
  if (node.jwt_secret_file) {
    try {
      secret = readFileSync(node.jwt_secret_file, 'utf8').replace(/\r?\n$/, '')
    } catch {
      throw new Error('Cannot read jwt_secret_file')
    }
  }
  required(secret, 'jwt_secret')
  if (algorithm === 'HS256') {
    if (secret.trimStart().startsWith('-----BEGIN ')) throw new Error('HS256 expects a shared secret')
    return new TextEncoder().encode(secret)
  }
  if (algorithm !== 'RS256') throw new Error('jwt_algorithm must be HS256 or RS256')
  let key
  try {
    key = createPrivateKey(secret)
  } catch {
    throw new Error('RS256 requires a valid RSA private key in PEM format')
  }
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048)
    throw new Error('RS256 requires an RSA private key of at least 2048 bits')
  return key
}

export function adminAuth(node) {
  const headers = { Accept: 'application/json' }
  const methods = []
  const type = node.type || 'default'
  if (!['default', 'key_auth', 'basic_auth', 'jwt'].includes(type))
    throw new Error('Unsupported Kong Admin API authentication type')
  if ((node.username || node.password) && type !== 'basic_auth')
    throw new Error('Select basic_auth for username and password')
  if ((node.jwt_key || node.jwt_secret || node.jwt_secret_file) && type !== 'jwt')
    throw new Error('Select jwt for JWT signing credentials')
  if (node.token) {
    headers['Kong-Admin-Token'] = header(node.token, 'token')
    methods.push('Admin Token')
  }
  if (type === 'key_auth' || node.kong_api_key) {
    headers.apikey = header(node.kong_api_key, 'kong_api_key')
    methods.push('API key')
  }
  if (node.authorization) {
    if (type === 'basic_auth' || type === 'jwt')
      throw new Error('Cannot combine authorization with basic_auth or jwt')
    headers.Authorization = header(node.authorization, 'authorization')
    methods.push('Authorization')
  }
  if (type === 'basic_auth') {
    const username = required(node.username, 'username')
    const password = required(node.password, 'password')
    if (username.includes(':')) throw new Error('Basic auth username cannot contain a colon')
    headers.Authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64')
    methods.push('Basic')
  }
  let sign
  if (type === 'jwt') {
    const issuer = required(node.jwt_key, 'jwt_key')
    const alg = node.jwt_algorithm || 'HS256'
    const key = signingKey(node, alg)
    methods.push('JWT ' + alg)
    // Match Konga's clock-skew allowance and two-minute expiration.
    sign = async () => {
      const now = Math.floor(Date.now() / 1000)
      return new SignJWT({})
        .setProtectedHeader({ alg, typ: 'JWT' })
        .setIssuer(issuer)
        .setIssuedAt(now)
        .setNotBefore(now - 60)
        .setExpirationTime(now + 120)
        .sign(key)
    }
  }
  return { auth: methods.join(' + ') || 'Direct', headers, sign }
}
