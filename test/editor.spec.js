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
  await page.locator('details[data-path="tags"] > summary').click()
  await expect(page.locator('[id="tags.0"]')).toHaveValue('one,two')
  await button(page, 'Add to tags').click()
  await page.locator('[id="tags.1"]').fill('three')
  await page.locator('[id="tags.0"]').fill('')
  await button(page, 'JSON').click()
  expect(JSON.parse(await page.getByLabel('JSON', { exact: true }).inputValue()).tags).toEqual([
    '',
    'three',
  ])
  await button(page, 'Form').click()
  await page.locator('details[data-path="tags"] > summary').click()
  await page.locator('[id="tags.0"]').fill('one,two')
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

test('a new plugin schema renders nested arrays, editable maps, constraints and help', async ({
  gateway,
}) => {
  const page = await gateway.open('Plugins')
  const base = gateway.get['/plugins'].data[0]
  const config = {
    mode: 'local',
    pools: [
      { name: 'east', weight: 1, extra: false },
      { name: 'west', weight: 2 },
    ],
    labels: { a: 'one', b: 'two' },
    vendor: { flag: true },
  }
  gateway.get['/plugins'] = { data: [{ ...base, config }] }
  gateway.get['/schemas/plugins/rate-limiting'] = {
    fields: [
      {
        config: {
          type: 'record',
          fields: [
            { mode: { type: 'string', one_of: ['local', 'remote'], default: 'local' } },
            { endpoint: { type: 'string', description: 'Remote endpoint hostname' } },
            {
              pools: {
                type: 'array',
                elements: {
                  type: 'record',
                  fields: [
                    { name: { type: 'string', required: true } },
                    { weight: { type: 'integer', between: [1, 10] } },
                  ],
                },
              },
            },
            { labels: { type: 'map', keys: { type: 'string' }, values: { type: 'string' } } },
            { vendor: { type: 'future_type' } },
          ],
        },
      },
    ],
    entity_checks: [
      {
        conditional: {
          if_field: 'config.mode',
          if_match: { eq: 'remote' },
          then_field: 'config.endpoint',
          then_match: { required: true },
        },
      },
    ],
  }
  await button(page, 'Refresh').click()
  await button(page, 'Edit').click()
  const input = (path) => page.locator('[id="config.' + path + '"]')
  const expand = (path) => page.locator('details[data-path="config.' + path + '"] > summary').click()
  await expect(page.getByText('Remote endpoint hostname')).toBeVisible()
  await expect(page.locator('label[for="config.endpoint"]')).toHaveAttribute(
    'title',
    'Remote endpoint hostname',
  )
  await expect(page.getByText('Default local', { exact: true })).toBeVisible()
  await expect(page.locator('.schema-note')).toContainText('future_type')
  await input('mode').selectOption('remote')
  await button(page, 'Save changes').click()
  await expect(page.getByRole('alert')).toContainText('config.endpoint')
  await expect(input('endpoint')).toBeFocused()
  await input('endpoint').fill('west.example.org')
  await expand('pools')
  await button(page, 'Move config.pools 1 down').click()
  await expand('pools.1')
  await expect(input('pools.1.name')).toHaveValue('east')
  await input('pools.1.weight').fill('15')
  await expand('pools')
  await button(page, 'Save changes').click()
  await expect(input('pools.1.weight')).toBeFocused()
  await input('pools.1.weight').fill('3')
  await button(page, 'Remove config.pools 1').click()
  await button(page, 'Add to config.pools').click()
  await expand('pools.1')
  await input('pools.1.name').fill('central')
  await expand('labels')
  await button(page, 'Remove config.labels 1').click()
  await button(page, 'Add to config.labels').click()
  await page.locator('[id="map-key:config.labels.1"]').fill('b')
  await button(page, 'JSON').click()
  await expect(page.getByRole('alert')).toContainText('unique')
  await page.locator('[id="map-key:config.labels.1"]').fill('c')
  await input('labels.1').fill('three')
  await button(page, 'Move config.labels 2 up').click()
  await expect(page.locator('[id="map-key:config.labels.0"]')).toHaveValue('c')
  expect(gateway.writes).toHaveLength(0)
  await button(page, 'JSON').click()
  const json = JSON.parse(await page.getByLabel('JSON', { exact: true }).inputValue())
  expect(json.config.vendor).toEqual(config.vendor)
  await button(page, 'Form').click()
  await save(page)
  expect(gateway.writes[0].payload).toEqual({
    config: {
      mode: 'remote',
      endpoint: 'west.example.org',
      pools: [{ name: 'east', weight: 3, extra: false }, { name: 'central' }],
      labels: { b: 'two', c: 'three' },
    },
  })
})

test('map key and value errors reveal the correct row even with dotted keys', async ({ gateway }) => {
  gateway.get['/schemas/services'] = {
    fields: [
      {
        labels: {
          type: 'map',
          len_max: 1,
          keys: { type: 'string', len_min: 2 },
          values: { type: 'string', len_min: 2 },
        },
      },
    ],
  }
  gateway.get['/services'].data[0].labels = { 'old.key': 'ok' }
  const page = await gateway.open('Services')
  await button(page, 'Edit').click()
  const expand = () => page.locator('details[data-path="labels"] > summary').click()
  await page.locator('details.advanced > summary').click()
  await expand()
  const key = page.locator('[id="map-key:labels.0"]')
  const value = page.locator('[id="labels.0"]')
  await key.fill('a')
  await expand()
  await button(page, 'Save changes').click()
  await expect(key).toBeFocused()
  await key.fill('new.key')
  await value.fill('x')
  await expand()
  await button(page, 'Save changes').click()
  await expect(value).toBeFocused()
  await value.fill('valid')
  await save(page)
  expect(gateway.writes[0].payload).toEqual({ labels: { 'new.key': 'valid' } })
})

test('plugin-specific constraints override base fields before submitting', async ({ gateway }) => {
  gateway.get['/schemas/plugins/rate-limiting'].fields.push({
    consumer: { type: 'foreign', reference: 'consumers', eq: null },
  })
  const page = await gateway.open('Plugins')
  await button(page, 'Edit').click()
  await page.locator('#consumer').fill(crypto.randomUUID())
  await button(page, 'Save changes').click()
  await expect(page.getByRole('alert')).toContainText('consumer')
  expect(gateway.writes).toHaveLength(0)
})

test('pasting a public key in a new nested PEM record preserves line breaks', async ({ gateway }) => {
  gateway.get['/keys'] = { data: [] }
  gateway.get['/schemas/keys'] = {
    fields: [{ pem: { type: 'record', fields: [{ public_key: { type: 'string' } }] } }],
  }
  const page = await gateway.open('Keys')
  await button(page, 'Add key').click()
  await page.locator('details[data-path="pem"] > summary').click()
  const text = 'example first line\nsecond line\n'
  await page.locator('textarea[id="pem.public_key"]').fill(text)
  await button(page, 'Create key').click()
  await expect(page.locator('dialog')).toHaveCount(0)
  expect(gateway.writes[0].payload).toEqual({ pem: { public_key: text } })
})

test('raw JSON follows the same plugin scope restrictions as the form', async ({ gateway }) => {
  gateway.get['/schemas/plugins/rate-limiting'].fields.push({ service: { type: 'foreign', eq: null } })
  const page = await gateway.open('Services')
  await page.getByRole('row').filter({ hasText: 'shop' }).getByText('Plugins').click()
  await button(page, 'Add plugin').click()
  await page.locator('#plugin').selectOption('rate-limiting')
  await expect(page.getByRole('alert')).toContainText('cannot be assigned')
  await button(page, 'JSON').click()
  await page
    .getByLabel('JSON', { exact: true })
    .fill(JSON.stringify({ name: 'rate-limiting', config: { minute: 10 } }))
  await button(page, 'Create plugin').click()
  await expect(page.getByRole('alert')).toContainText('cannot be assigned')
  expect(gateway.writes).toHaveLength(0)
})

test('record properties named key have separate focus targets from map keys', async ({ gateway }) => {
  gateway.get['/schemas/services'] = {
    fields: [
      {
        labels: {
          type: 'map',
          values: { type: 'record', fields: [{ key: { type: 'string', len_min: 2 } }] },
        },
      },
    ],
  }
  gateway.get['/services'].data[0].labels = { first: { key: 'valid' } }
  const page = await gateway.open('Services')
  await button(page, 'Edit').click()
  await page.locator('details.advanced > summary').click()
  await page.locator('details[data-path="labels"] > summary').click()
  const record = page.locator('details[data-path="labels.0"] > summary')
  await record.click()
  const input = page.locator('[id="labels.0.key"]')
  await input.fill('a')
  await record.click()
  await button(page, 'Save changes').click()
  await expect(input).toBeFocused()
  await expect(page.locator('[id="map-key:labels.0"]')).toHaveValue('first')
  expect(gateway.writes).toHaveLength(0)
})

test('default options send the default and a stored null stays distinguishable', async ({ gateway }) => {
  const config = { policy: 'redis', sync: null, status: 503 }
  gateway.get['/plugins'] = { data: [{ ...plugin, enabled: false, config }] }
  gateway.get['/schemas/plugins'] = {
    fields: [
      { name: { type: 'string' } },
      { enabled: { type: 'boolean', required: true, default: true } },
      { config: { type: 'record' } },
    ],
  }
  gateway.get['/schemas/plugins/rate-limiting'] = {
    fields: [
      {
        config: {
          type: 'record',
          fields: [
            { policy: { type: 'string', one_of: ['local', 'redis'], default: 'local' } },
            { sync: { type: 'boolean', default: true } },
            { status: { type: 'integer', required: true, default: 429 } },
          ],
        },
      },
    ],
  }
  const page = await gateway.open('Plugins')
  await button(page, 'Edit').click()
  const input = (path) => page.locator('[id="' + path + '"]')
  await expect(input('config.sync').locator('option:checked')).toHaveText('Unset')
  await input('enabled').selectOption({ label: 'true (default)' })
  await input('config.policy').selectOption({ label: 'local (default)' })
  await input('config.status').fill('')
  await save(page)
  expect(gateway.writes.map(({ payload }) => payload)).toEqual([
    { enabled: true, config: { policy: 'local', status: 429 } },
  ])
})

test('the consumer type that Kong Enterprise refuses is neither shown nor sent', async ({ gateway }) => {
  const consumer = { id: crypto.randomUUID(), username: 'demo', custom_id: null, type: 0 }
  gateway.get['/consumers'] = { data: [consumer] }
  gateway.get['/schemas/consumers'] = {
    fields: [
      { username: { type: 'string' } },
      { custom_id: { type: 'string' } },
      { type: { type: 'integer', default: 0, required: true } },
    ],
  }
  const page = await gateway.open('Consumers')
  await button(page, 'Edit').click()
  await page.locator('#custom_id').fill('c-1')
  await expect(page.locator('#type')).toHaveCount(0)
  await save(page)
  await button(page, 'Edit').click()
  await button(page, 'JSON').click()
  await page.getByLabel('JSON', { exact: true }).fill(JSON.stringify({ ...consumer, custom_id: 'c-2' }))
  await save(page)
  expect(gateway.writes.map(({ payload }) => payload)).toEqual([
    { custom_id: 'c-1' },
    { custom_id: 'c-2' },
  ])
})
