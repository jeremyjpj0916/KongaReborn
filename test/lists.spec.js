import { test as base, expect } from '@playwright/test'
import { buildServer } from '../api/server.js'

const password = crypto.randomUUID()
const test = base.extend({
  openList: async ({ page }, use) => {
    let respond
    const transport = async (url, { method, body }) => {
      const { pathname, searchParams } = new URL(url)
      if (pathname === '/')
        return Response.json({
          version: '3.16.0.5',
          configuration: { database: 'postgres', role: 'traditional' },
          plugins: { available_on_server: {}, enabled_in_cluster: [] },
        })
      if (pathname === '/status')
        return Response.json({ server: { connections_active: 1 }, database: { reachable: true } })
      return respond(pathname, method, searchParams, body)
    }
    const app = buildServer({ KONGA_PASSWORD: password }, { transport })
    try {
      const url = await app.listen({ host: '127.0.0.1', port: 0 })
      page.on('dialog', (dialog) => dialog.accept())
      await use(async (name, handler) => {
        respond = handler
        await page.goto(url)
        await expect(page.getByText('Reachable', { exact: true })).toBeVisible()
        await page.getByRole('link', { name, exact: true }).first().click()
      })
    } finally {
      await app.close()
    }
  },
})
test.use({ httpCredentials: { username: 'admin', password } })

const button = (page, name) => page.getByRole('button', { name, exact: true })
const failure = (message) => Response.json({ message }, { status: 503 })
const service = (name) => ({
  id: crypto.randomUUID(),
  name,
  protocol: 'http',
  host: name + '.example.org',
  port: 80,
})

test('deleting the last row locks out competing actions and retries only the previous page read', async ({
  page,
  openList,
}) => {
  const first = service('first')
  const last = service('last')
  const deletion = Promise.withResolvers()
  const reload = Promise.withResolvers()
  const requests = []
  let deleted = false
  let failRead = false
  await openList('Services', async (path, method, query) => {
    requests.push([method, path, query.get('offset'), query.get('tags')])
    if (method === 'DELETE') {
      await deletion.promise
      deleted = true
      failRead = true
      return new Response(null, { status: 204 })
    }
    if (failRead) {
      failRead = false
      return reload.promise
    }
    if (deleted) return Response.json({ data: [first] })
    return Response.json(query.has('offset') ? { data: [last] } : { data: [first], offset: 'end' })
  })

  try {
    await button(page, 'Next').click()
    await expect(button(page, 'last')).toBeVisible()
    await page.getByLabel('Filter by tags').fill('competing')
    await button(page, 'Delete').click()
    await expect(button(page, 'Refresh')).toBeDisabled()
    await expect(page.getByRole('combobox', { name: 'Gateway' })).toBeDisabled()
    await page.locator('aside').getByText('Routes').click()
    await expect(page).toHaveURL(/#services$/)
    await expect(button(page, 'Inspect')).toBeDisabled()
    await expect(button(page, 'last')).toBeDisabled()
    await expect(button(page, 'Apply')).toBeDisabled()
    await page.locator('form.tags').dispatchEvent('submit')
    deletion.resolve()
    await expect(page.getByText('Loading…')).toBeVisible()
    await expect(button(page, 'last')).toHaveCount(0)
    await expect(button(page, 'Add service')).toBeDisabled()
  } finally {
    deletion.resolve()
    reload.resolve(failure('list offline'))
  }
  await expect(page.getByRole('alert')).toContainText('list offline')
  await expect(page.getByRole('alert')).toContainText('Deleted successfully')
  await expect(page.getByRole('status')).toHaveCount(0)
  await expect(button(page, 'Delete')).toHaveCount(0)
  await expect(button(page, 'Edit')).toHaveCount(0)
  await expect(button(page, 'Next')).toBeDisabled()
  await button(page, 'Retry').click()
  await expect(button(page, 'first')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(button(page, 'Delete')).toBeEnabled()
  expect(requests).toEqual([
    ['GET', '/services', null, null],
    ['GET', '/services', 'end', null],
    ['DELETE', '/services/' + last.id, null, null],
    ['GET', '/services', null, null],
    ['GET', '/services', null, null],
  ])
})

test('a saved edit with a failed reload cannot reopen the old row', async ({ page, openList }) => {
  const row = service('billing')
  let writes = 0
  let failRead = false
  await openList('Services', (path, method, query, body) => {
    if (path === '/schemas/services')
      return Response.json({ name: 'services', fields: [{ host: { type: 'string', required: true } }] })
    if (method === 'PATCH' && path === '/services/' + row.id) {
      writes++
      row.host = JSON.parse(body).host
      failRead = true
      return Response.json(row)
    }
    if (failRead) {
      failRead = false
      return failure('refresh failed')
    }
    return Response.json({ data: [row] })
  })
  await button(page, 'Edit').click()
  await page.locator('#host').fill('updated.example.org')
  await button(page, 'Save changes').click()
  await expect(page.getByRole('alert')).toContainText('refresh failed')
  await expect(button(page, 'billing')).toHaveCount(0)
  await expect(button(page, 'Inspect')).toHaveCount(0)
  await expect(page.getByRole('status')).toHaveCount(0)
  await button(page, 'Retry').click()
  await expect(page.getByText('http://updated.example.org:80')).toBeVisible()
  expect(writes).toBe(1)
})

test('service routes filter by displayed hosts and expressions and link to the selected route plugins', async ({
  page,
  openList,
}) => {
  const parent = service('store')
  const host = { id: crypto.randomUUID(), name: 'catalog', hosts: ['shop.example.org'] }
  const expression = { id: crypto.randomUUID(), name: 'cart', expression: 'http.path == "/checkout"' }
  await openList('Services', (path) => {
    if (path === '/services') return Response.json({ data: [parent] })
    if (path === '/services/' + parent.id + '/routes') return Response.json({ data: [host, expression] })
    if (path === '/routes/' + expression.id + '/plugins')
      return Response.json({ data: [{ id: crypto.randomUUID(), name: 'rate-limiting' }] })
    return failure('Unexpected collection')
  })
  await page.getByRole('row').getByRole('link', { name: 'Routes' }).click()
  await expect(button(page, 'cart')).toBeVisible()
  const filter = page.getByLabel('Filter page')
  await filter.fill(' SHOP.EXAMPLE ')
  await expect(button(page, 'catalog')).toBeVisible()
  await expect(button(page, 'cart')).toHaveCount(0)
  await filter.fill('/checkout')
  await expect(button(page, 'catalog')).toHaveCount(0)
  const plugins = page
    .getByRole('row')
    .filter({ hasText: 'cart' })
    .getByRole('link', { name: 'Plugins' })
  await expect(plugins).toHaveAttribute('href', '#routes/' + expression.id + '/plugins')
  await plugins.click()
  await expect(button(page, 'rate-limiting')).toBeVisible()
})

test('health updates stay on target 26 and a later failure clears the earlier success', async ({
  page,
  openList,
}) => {
  const upstream = { id: crypto.randomUUID(), name: 'pool' }
  const targets = Array.from({ length: 26 }, (_, i) => ({
    id: crypto.randomUUID(),
    target: 'server-' + (i + 1) + ':80',
    health: 'UNHEALTHY',
  }))
  const root = '/upstreams/' + upstream.id
  const last = targets.at(-1)
  const offsets = []
  const writes = []
  await openList('Upstreams', (path, method, query) => {
    if (path === '/upstreams') return Response.json({ data: [upstream] })
    if (path === root + '/health') {
      offsets.push(query.get('offset'))
      return Response.json(
        query.has('offset') ? { data: [last] } : { data: targets.slice(0, 25), offset: 'tail' },
      )
    }
    if (method === 'PUT') {
      writes.push(path)
      if (writes.length > 1) return failure('health update rejected')
      last.health = 'HEALTHY'
      return new Response(null, { status: 204 })
    }
    return failure('Unexpected request')
  })
  await page.getByRole('link', { name: 'Target health' }).click()
  await button(page, 'Next').click()
  await expect(button(page, last.target)).toBeVisible()
  await button(page, 'Mark healthy').click()
  await expect(page.getByRole('status')).toHaveText('Target health updated')
  await expect(page.getByText('HEALTHY', { exact: true })).toBeVisible()
  await expect(page.getByText('1 shown · Page 2')).toBeVisible()
  await button(page, 'Mark unhealthy').click()
  await expect(page.getByRole('alert')).toContainText('health update rejected')
  await expect(page.getByRole('status')).toHaveCount(0)
  await expect(button(page, 'Previous')).toBeEnabled()
  expect(offsets).toEqual([null, 'tail', 'tail'])
  expect(writes).toEqual([
    root + '/targets/' + last.id + '/healthy',
    root + '/targets/' + last.id + '/unhealthy',
  ])
})

test('a repeated cursor stops Next while Previous and a fresh tag search still work', async ({
  page,
  openList,
}) => {
  const offsets = []
  await openList('Services', (path, method, query) => {
    const cursor = query.get('offset')
    offsets.push(cursor)
    return Response.json({
      data: [service(query.get('tags') || cursor || 'start')],
      offset: cursor === 'A' ? 'B' : 'A',
    })
  })
  await button(page, 'Next').click()
  await expect(button(page, 'A')).toBeVisible()
  await button(page, 'Next').click()
  await expect(button(page, 'B')).toBeVisible()
  await expect(button(page, 'Next')).toBeDisabled()
  await expect(page.getByRole('alert')).toContainText('cursor')
  await button(page, 'Previous').click()
  await expect(button(page, 'A')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(button(page, 'Next')).toBeEnabled()
  await page.getByLabel('Filter by tags').fill('fresh')
  await button(page, 'Apply').click()
  await expect(button(page, 'fresh')).toBeVisible()
  await expect(button(page, 'Next')).toBeEnabled()
  expect(offsets).toEqual([null, 'A', 'B', 'A', null])
})
