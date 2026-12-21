import { createHash, timingSafeEqual } from 'node:crypto'

import { adminAuth } from './admin-auth.js'

function parseList(raw, key, fallback) {
  if (raw === undefined) return fallback
  try {
    const entries = JSON.parse(raw)
    if (Array.isArray(entries) && entries.length && entries.every((entry) => entry instanceof Object))
      return entries
  } catch {
    /* Do not include configuration secrets in startup errors. */
  }
  throw new Error(key + ' must be a non-empty JSON array of objects')
}

function digest(value) {
  return createHash('sha256').update(value).digest()
}

export function config(env) {
  const users = parseList(env.KONGA_USERS, 'KONGA_USERS', [
    { username: 'admin', password: env.KONGA_PASSWORD },
  ])
  const credentials = new Map()
  for (const { username, password, readOnly = false } of users) {
    if (
      typeof username !== 'string' ||
      !/^[\w.@-]+$/.test(username) ||
      credentials.has(username) ||
      typeof password !== 'string' ||
      password.length < 12 ||
      typeof readOnly !== 'boolean'
    )
      throw new Error('Set KONGA_PASSWORD (12+ characters) or valid, unique KONGA_USERS')
    credentials.set(username, { password: digest(password), readOnly })
  }
  const labels = new Set()
  const nodes = parseList(env.KONGA_NODES, 'KONGA_NODES', [
    {
      name: 'Local gateway',
      kong_admin_url: env.KONG_ADMIN_URL ?? 'http://127.0.0.1:8001',
      token: env.KONG_ADMIN_TOKEN,
      type: env.KONG_ADMIN_AUTH_TYPE,
      kong_api_key: env.KONG_ADMIN_API_KEY,
      username: env.KONG_ADMIN_USERNAME,
      password: env.KONG_ADMIN_PASSWORD,
      jwt_key: env.KONG_ADMIN_JWT_KEY,
      jwt_algorithm: env.KONG_ADMIN_JWT_ALGORITHM,
      jwt_secret: env.KONG_ADMIN_JWT_SECRET,
      jwt_secret_file: env.KONG_ADMIN_JWT_SECRET_FILE,
      authorization: env.KONG_ADMIN_AUTHORIZATION,
      workspace: env.KONG_WORKSPACE,
    },
  ]).map((node) => {
    const { name, kong_admin_url, workspace = '', readOnly = false } = node
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      !URL.canParse(kong_admin_url) ||
      typeof readOnly !== 'boolean' ||
      typeof workspace !== 'string' ||
      !/^([\w-][\w.-]*)?$/.test(workspace)
    )
      throw new Error('Invalid KONGA_NODES entry')
    const base = new URL(kong_admin_url)
    if (
      !['http:', 'https:'].includes(base.protocol) ||
      base.username ||
      base.password ||
      base.search ||
      base.hash
    )
      throw new Error('Use an HTTP(S) Kong Admin URL without credentials, query or fragment')
    const label = JSON.stringify([name.trim(), workspace])
    if (labels.has(label)) throw new Error('Give every Kong connection a distinct name and workspace')
    labels.add(label)
    const rootUrl = base.href
    const url = rootUrl.replace(/\/+$/, '')
    // Indexes change on reorder. Bind the public ID to the exact non-secret destination
    // so an old tab cannot silently follow a retargeted connection after restart.
    const id = digest(JSON.stringify([name, rootUrl, workspace])).toString('hex')
    return { id, name, url, rootUrl, workspace, readOnly, ...adminAuth(node) }
  })
  return {
    nodes,
    authenticate(header) {
      if (!/^basic /i.test(header)) return
      const input = Buffer.from(header.slice(6), 'base64').toString()
      const index = input.indexOf(':')
      const username = input.slice(0, index)
      const user = credentials.get(username)
      // Compare even for an unknown name so the response time does not reveal it.
      const matches = timingSafeEqual(user?.password ?? digest(''), digest(input.slice(index + 1)))
      if (index > 0 && user && matches) return { username, readOnly: user.readOnly }
    },
  }
}
