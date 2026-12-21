import { createHash, timingSafeEqual } from 'node:crypto'

function parseList(raw, key, fallback) {
  if (raw === undefined) return fallback
  try {
    const entries = JSON.parse(raw)
    if (Array.isArray(entries) && entries.length) return entries
  } catch {
    /* Do not include configuration secrets in startup errors. */
  }
  throw new Error(key + ' must be a non-empty JSON array')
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
  const nodes = parseList(env.KONGA_NODES, 'KONGA_NODES', [
    {
      name: 'Local gateway',
      kong_admin_url: env.KONG_ADMIN_URL ?? 'http://127.0.0.1:8001',
      token: env.KONG_ADMIN_TOKEN,
      workspace: env.KONG_WORKSPACE,
    },
  ]).map((node) => {
    const {
      name,
      kong_admin_url,
      workspace = '',
      token,
      kong_api_key,
      authorization,
      readOnly = false,
    } = node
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
    const headers = { Accept: 'application/json' }
    if (token) headers['Kong-Admin-Token'] = token
    if (kong_api_key) headers.apikey = kong_api_key
    if (authorization) headers.Authorization = authorization
    return { name, url: base.href.replace(/\/+$/, ''), workspace, headers, readOnly }
  })
  return {
    nodes,
    authenticate(header) {
      if (!header?.startsWith('Basic ')) return
      const input = Buffer.from(header.slice(6), 'base64').toString()
      const index = input.indexOf(':')
      const username = input.slice(0, index)
      const user = credentials.get(username)
      if (index > 0 && user && timingSafeEqual(user.password, digest(input.slice(index + 1))))
        return { username, readOnly: user.readOnly }
    },
  }
}
