import { test as base, expect } from '@playwright/test'
import { buildServer } from '../api/server.js'

const serviceId = crypto.randomUUID()
const plugin = {
  id: crypto.randomUUID(),
  name: 'rate-limiting',
  enabled: true,
  config: { minute: 10, policy: 'local' },
}
const scoped = `/services/${serviceId}/plugins`
const pluginSchema = {
  fields: [
    { name: { type: 'string' } },
    { enabled: { type: 'boolean' } },
    { config: { type: 'record' } },
  ],
}
const settings = {
  fields: [{ minute: { type: 'integer' } }, { policy: { type: 'string', one_of: ['local', 'redis'] } }],
  type: 'record',
}
const test = base.extend({
  gateway: async ({ browser }, use) => {
    const password = crypto.randomUUID()
    const writes = []
    const get = {
      '/': {
        version: '3.9.5',
        configuration: { database: 'postgres', role: 'traditional' },
        plugins: { available_on_server: ['rate-limiting'] },
      },
      '/status': {
        database: { reachable: true },
        server: {
          total_requests: 1,
          connections_active: 1,
          connections_reading: 0,
          connections_writing: 1,
          connections_waiting: 0,
        },
      },
      '/services': {
        data: [{ id: serviceId, name: 'shop', host: 'example.org', protocol: 'http', port: 80 }],
      },
      '/plugins': { data: [plugin] },
      [scoped]: { data: [plugin] },
      '/schemas/plugins': pluginSchema,
      '/schemas/plugins/rate-limiting': { fields: [{ config: settings }] },
    }
    async function transport(url, { method, body }) {
      const path = new URL(url).pathname
      if (method === 'GET') {
        const response = get[path]
        if (typeof response === 'function') return response()
        return response
          ? Response.json(response)
          : Response.json({ message: 'Unexpected read' }, { status: 404 })
      }
      const payload = JSON.parse(body)
      writes.push({ path, method, payload })
      const create = method === 'POST'
      const id = create ? crypto.randomUUID() : path.split('/').at(-1)
      return Response.json({ ...payload, id }, { status: create ? 201 : 200 })
    }
    const app = buildServer({ KONGA_PASSWORD: password }, { transport })
    const url = await app.listen({ host: '127.0.0.1', port: 0 })
    const context = await browser.newContext({ httpCredentials: { username: 'admin', password } })
    async function open(name) {
      const page = await context.newPage()
      await page.goto(url)
      await expect(page.getByText('Reachable', { exact: true })).toBeVisible()
      await page.getByRole('link', { name, exact: true }).first().click()
      return page
    }
    try {
      await use({ open, get, writes })
    } finally {
      await context.close()
      await app.close()
    }
  },
})

const button = (page, name) => page.getByRole('button', { name, exact: true })
const minute = (page) => page.locator('[id="config.minute"]')
async function save(page) {
  await button(page, 'Save changes').click()
  await expect(page.locator('dialog')).toHaveCount(0)
}

for (const [scope, path] of [
  ['global', '/plugins'],
  ['service', scoped],
]) {
  test(`repeated mode changes preserve sparse PATCH bodies for ${scope} plugins`, async ({
    gateway,
  }) => {
    const page = await gateway.open(scope === 'service' ? 'Services' : 'Plugins')
    if (scope === 'service')
      await page.getByRole('row').filter({ hasText: 'shop' }).getByText('Plugins').click()
    await expect(button(page, 'Add plugin')).toBeVisible()
    for (const draft of [
      { enabled: false },
      { config: null },
      { config: {} },
      { config: { minute: 12 } },
    ]) {
      await button(page, 'Edit').click()
      await button(page, 'JSON').click()
      const json = page.getByLabel('JSON', { exact: true })
      await json.fill(JSON.stringify(draft))
      await button(page, 'Form').click()
      await expect(page.locator('#plugin')).toHaveValue(plugin.name)
      await expect(minute(page)).toHaveValue(String(draft.config?.minute ?? ''))
      await button(page, 'JSON').click()
      expect(JSON.parse(await json.inputValue())).toEqual(draft)
      await button(page, 'Form').click()
      await save(page)
      expect(gateway.writes.at(-1)).toEqual({
        path: path + '/' + plugin.id,
        method: 'PATCH',
        payload: draft,
      })
    }
    expect(gateway.writes).toHaveLength(4)
  })
}

test('two editors with the same starting row send independent setting changes', async ({ gateway }) => {
  const first = await gateway.open('Plugins')
  const second = await gateway.open('Plugins')
  await button(first, 'Edit').click()
  await button(second, 'Edit').click()
  await minute(first).fill('15')
  await second.locator('[id="config.policy"]').selectOption('redis')
  await save(first)
  await save(second)
  expect(gateway.writes.map(({ payload }) => payload)).toEqual([
    { config: { minute: 15 } },
    { config: { policy: 'redis' } },
  ])
})

test('incomplete exponents and fractional integers block both actions, zero and clearing survive', async ({
  gateway,
}) => {
  const page = await gateway.open('Plugins')
  await button(page, 'Edit').click()
  const input = minute(page)
  await input.fill('')
  await input.pressSequentially('1e')
  await button(page, 'JSON').click()
  await expect(page.getByRole('alert')).toContainText('config.minute')
  await button(page, 'Save changes').click()
  await expect(input).toBeVisible()
  await input.fill('1.5')
  await button(page, 'JSON').click()
  await expect(input).toBeVisible()
  await button(page, 'Save changes').click()
  await expect(input).toBeVisible()
  expect(gateway.writes).toHaveLength(0)
  await input.fill('0')
  await button(page, 'JSON').click()
  await button(page, 'Form').click()
  await save(page)
  await button(page, 'Edit').click()
  await minute(page).fill('')
  await save(page)
  expect(gateway.writes.map(({ payload }) => payload)).toEqual([
    { config: { minute: 0 } },
    { config: { minute: null } },
  ])
})

test('failed schema loads retry without dropping JSON or allowing edits during transition', async ({
  gateway,
}) => {
  let attempts = 0
  const pending = Promise.withResolvers()
  gateway.get['/schemas/plugins/rate-limiting'] = () => {
    if (++attempts === 1) return Response.json({ message: 'Unavailable' }, { status: 503 })
    return pending.promise
  }
  const page = await gateway.open('Plugins')
  await button(page, 'Add plugin').click()
  await button(page, 'JSON').click()
  const json = page.locator('textarea[aria-label="JSON"]')
  const draft = { name: plugin.name, config: { minute: 25 } }
  await json.fill(JSON.stringify(draft))
  await button(page, 'Form').click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(json).toHaveValue(JSON.stringify(draft))
  await button(page, 'Form').click()
  try {
    await expect(json).toBeDisabled()
    await expect(page.locator('dialog footer .primary')).toBeDisabled()
    await expect(page.locator('dialog .fields button')).toBeDisabled()
  } finally {
    pending.resolve(Response.json({ fields: [{ config: settings }] }))
  }
  await expect(minute(page)).toHaveValue('25')
  expect(attempts).toBe(2)
  await button(page, 'Create plugin').click()
  await expect(page.locator('dialog')).toHaveCount(0)
  expect(gateway.writes).toEqual([{ path: '/plugins', method: 'POST', payload: draft }])
})

test('base schema retry restores fields and a string list containing commas', async ({ gateway }) => {
  let attempts = 0
  gateway.get['/schemas/services'] = () => {
    if (++attempts === 1) return Response.json({ message: 'Unavailable' }, { status: 503 })
    return Response.json({ fields: [{ tags: { type: 'set', elements: { type: 'string' } } }] })
  }
  gateway.get['/services'].data[0].tags = ['one,two']
  const page = await gateway.open('Services')
  await button(page, 'Edit').click()
  await expect(page.getByRole('alert')).toBeVisible()
  await button(page, 'Form').click()
  const tags = page.locator('#tags')
  const values = JSON.parse(await tags.inputValue())
  await tags.fill(JSON.stringify([...values, 'three']))
  await save(page)
  expect(gateway.writes[0].payload).toEqual({ tags: ['one,two', 'three'] })
})

test('key set picker uses the registered path and follows manual UUID edits', async ({ gateway }) => {
  const first = crypto.randomUUID()
  const second = crypto.randomUUID()
  gateway.get['/keys'] = { data: [{ id: crypto.randomUUID(), set: { id: first } }] }
  gateway.get['/schemas/keys'] = { fields: [{ set: { type: 'foreign', reference: 'key_sets' } }] }
  gateway.get['/key-sets'] = {
    data: [
      { id: first, name: 'first' },
      { id: second, name: 'second' },
    ],
  }
  const page = await gateway.open('Keys')
  await button(page, 'Edit').click()
  await button(page, 'Browse').click()
  const picker = page.getByLabel('Select set')
  const input = page.locator('#set')
  await expect(picker).toHaveValue(first)
  await input.fill(second)
  await expect(picker).toHaveValue(second)
  await input.fill(crypto.randomUUID())
  await expect(picker).toHaveValue('')
  await picker.selectOption(second)
  await expect(input).toHaveValue(second)
  await save(page)
  expect(gateway.writes[0].payload).toEqual({ set: { id: second } })
})
