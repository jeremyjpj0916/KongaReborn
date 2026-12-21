import { test, expect } from '@playwright/test'
import { buildServer } from '../api/server.js'

const gateway = process.env.DISPOSABLE_GATEWAY
const password = crypto.randomUUID()
test.skip(!gateway, 'Run via npm run test:gateway to read disposable gateway schemas')
test.use({ httpCredentials: { username: 'admin', password } })

async function read(path) {
  const response = await fetch(new URL(path, gateway), { redirect: 'error' })
  expect(response.status, 'GET ' + path).toBe(200)
  return response.json()
}

const button = (page, name) => page.getByRole('button', { name, exact: true })

async function edit(page, section, row, patch, change) {
  const { version, plugins } = await read('/')
  const path = '/' + section.toLowerCase()
  const id = crypto.randomUUID()
  const schema = '/schemas' + path
  const reads = {
    '/': { version, plugins, configuration: { database: 'postgres', role: 'traditional' } },
    '/status': { server: { total_requests: 1 } },
    [path]: { data: [{ id, ...row }] },
    [schema]: await read(schema),
  }
  if (path === '/plugins') {
    const config = schema + '/' + row.name
    reads[config] = await read(config)
  }

  // Only the GETs above reach Kong. Replay the schemas on a writable node even in DB-less mode.
  const writes = []
  async function transport(url, { method, body }) {
    const endpoint = new URL(url).pathname
    if (method === 'GET') {
      if (Object.hasOwn(reads, endpoint)) return Response.json(reads[endpoint])
      return Response.json({ message: 'Unexpected read' }, { status: 404 })
    }
    const payload = JSON.parse(body)
    writes.push({ method, path: endpoint, payload })
    return Response.json({ id, ...payload })
  }

  const app = buildServer({ KONGA_PASSWORD: password }, { transport })
  try {
    const base = await app.listen({ host: '127.0.0.1', port: 0 })
    await page.goto(base)
    await expect(page.locator('.subtitle')).toContainText('Kong Gateway ' + version)
    await page.getByRole('link', { name: section, exact: true }).first().click()
    await button(page, 'Edit').click()
    await change()
    await button(page, 'Save changes').click()
    await expect(page.getByText('Changes saved', { exact: true })).toBeVisible()
    expect(writes, 'Kong ' + version).toEqual([
      { method: 'PATCH', path: path + '/' + id, payload: patch },
    ])
  } finally {
    await app.close()
  }
}

async function expand(details) {
  if ((await details.getAttribute('open')) === null) {
    await details.locator(':scope > summary').first().click()
  }
}

async function roundTrip(page, paths, field, before, after, draft) {
  const dialog = page.locator('dialog')
  const input = dialog.locator(`[id="${field}"]`)
  async function reveal() {
    const records = paths.map((path) => page.locator(`details[data-path="${path}"]`))
    await expect(records[0]).toBeAttached()
    const advanced = dialog.locator('details.advanced').filter({ has: records[0] })
    if (await advanced.count()) await expand(advanced)
    for (const record of records) await expand(record)
    await expect(input).toBeVisible()
  }
  await reveal()
  await expect(input).toHaveValue(before)
  await input.fill(after)
  // Check the full draft on both sides of a form rebuild, including fields missing from the schema.
  for (let i = 0; i < 2; i++) {
    await button(page, 'JSON').click()
    const json = page.getByLabel('JSON', { exact: true })
    expect(JSON.parse(await json.inputValue())).toEqual(draft)
    await button(page, 'Form').click()
    await reveal()
    await expect(input).toHaveValue(after)
  }
}

test('edit nested health checks using the gateway upstream schema', async ({ page }) => {
  const row = {
    name: 'inventory.example.org',
    algorithm: 'round-robin',
    healthchecks: { active: { healthy: { interval: 5 } } },
    future_setting: { enabled: false },
  }
  const patch = { healthchecks: { active: { healthy: { interval: 12 } } } }
  await edit(page, 'Upstreams', row, patch, async () => {
    const paths = ['healthchecks', 'healthchecks.active', 'healthchecks.active.healthy']
    await roundTrip(page, paths, 'healthchecks.active.healthy.interval', '5', '12', { ...row, ...patch })
  })
})

test('edit a request-transformer header using the gateway plugin schema', async ({ page }) => {
  const add = {
    headers: ['X-Source:old', 'X-Trace:inventory'],
    querystring: ['view:summary'],
    future_setting: ['keep'],
  }
  const row = { name: 'request-transformer', enabled: true, config: { add } }
  const headers = ['X-Source:shop,inventory', 'X-Trace:inventory']
  const patch = { config: { add: { headers } } }
  await edit(page, 'Plugins', row, patch, async () => {
    const paths = ['config.add', 'config.add.headers']
    const draft = { ...row, config: { add: { ...add, headers } } }
    await roundTrip(page, paths, 'config.add.headers.0', add.headers[0], headers[0], draft)
  })
})
