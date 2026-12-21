import { test, expect } from '@playwright/test'
import { buildServer } from '../api/server.js'
import { collections } from '../api/entities.js'

const serviceId = crypto.randomUUID()
async function withConsole(browser, handle, work) {
  const password = crypto.randomUUID()
  const nodes = ['blue', 'green'].map((workspace) => ({
    name: 'Cluster',
    workspace,
    kong_admin_url: 'https://gateway.example.org',
  }))
  const calls = []
  const transport = async (url, options) => {
    const path = new URL(url).pathname
    calls.push(path)
    const custom = await handle(path, options)
    if (custom) return custom
    if (path === '/') return Response.json({ version: '3.9.5', configuration: { database: 'postgres' } })
    if (path === '/status') return Response.json({ server: { total_requests: 100 } })
    return Response.json({
      data: path.endsWith('/services')
        ? [{ id: serviceId, name: 'inventory', protocol: 'http', host: 'example.org', port: 80 }]
        : [],
    })
  }
  const app = buildServer(
    { KONGA_PASSWORD: password, KONGA_NODES: JSON.stringify(nodes) },
    { transport },
  )
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  const context = await browser.newContext({ httpCredentials: { username: 'admin', password } })
  const page = await context.newPage()
  try {
    await page.goto(base)
    await page.getByRole('combobox', { name: 'Gateway' }).selectOption({ label: 'Cluster / green' })
    await expect(page.getByRole('definition').filter({ hasText: 'green' })).toBeVisible()
    await work({ page, context, base, calls })
  } finally {
    await context.close()
    await app.close()
  }
}

test('selection survives reload, new tabs and history without defaulting a stale link', async ({
  browser,
}) => {
  await withConsole(
    browser,
    () => {},
    async ({ page, context, base, calls }) => {
      const selected = new URL(page.url()).searchParams.get('node')
      expect(selected).toBeTruthy()
      await page.locator('aside').getByText('Services').click()
      await expect(page.getByText('inventory')).toBeVisible()
      await page.reload()
      await expect(page.getByText('inventory')).toBeVisible()
      const link = await page
        .locator('tbody')
        .getByText('Routes')
        .evaluate((el) => el.href)
      const tab = await context.newPage()
      await tab.goto(link)
      await expect(tab.getByText('No entries yet')).toBeVisible()
      expect(calls).toContain('/green/services/' + serviceId + '/routes')
      expect(calls.some((p) => p.startsWith('/blue/'))).toBeFalsy()
      await page.getByRole('combobox', { name: 'Gateway' }).selectOption({ label: 'Cluster / blue' })
      await expect(page.getByRole('definition').filter({ hasText: 'blue' })).toBeVisible()
      await page.goBack()
      await expect(page.getByText('inventory')).toBeVisible()
      await expect(page.getByRole('combobox', { name: 'Gateway' })).toHaveValue(selected)
      await page.goto(base + '/?node=removed#services')
      await expect(page.getByRole('alert')).toContainText('Select a gateway')
      await expect(page.getByText('Add service')).toHaveCount(0)
    },
  )
})

test('restore stays visible and exclusive through refresh, gateway and hash navigation attempts', async ({
  browser,
}) => {
  const latch = Promise.withResolvers()
  let writes = 0
  await withConsole(
    browser,
    async (path, options) => {
      if (options.method !== 'POST') return
      writes++
      if (writes === 2) {
        await latch.promise
        return Response.json({ message: 'conflict' }, { status: 409 })
      }
      return Response.json(JSON.parse(options.body), { status: 201 })
    },
    async ({ page, calls }) => {
      await page.locator('aside').getByText('Snapshots').click()
      const data = Object.fromEntries(Object.keys(collections).map((k) => [k, []]))
      data.services = [{ id: serviceId }, { id: crypto.randomUUID() }]
      await page.locator('input[type=file]').setInputFiles({
        name: 'transfer.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ format: 'konga-reborn/1', data })),
      })
      page.once('dialog', (d) => d.accept())
      await page.getByRole('button', { name: /Import into/ }).click()
      try {
        await expect(page.getByRole('status')).toContainText('Created 1 of 2')
        await expect(page.getByRole('button', { name: 'Refresh' })).toBeDisabled()
        await expect(page.getByRole('button', { name: /Import into/ })).toBeDisabled()
        await expect(page.getByRole('combobox', { name: 'Gateway' })).toBeDisabled()
        await page.locator('aside').getByText('Services').click()
        await page.evaluate(() => {
          location.hash = 'routes'
        })
        await expect(page).toHaveURL(/#snapshots$/)
        await expect(page.getByRole('status')).toContainText('green')
      } finally {
        latch.resolve()
      }
      await expect(page.getByRole('alert')).toContainText('conflict')
      await expect(page.getByRole('alert')).toContainText('1 of 2')
      expect(writes).toBe(2)
      expect(calls.filter((p) => p === '/green/services')).toHaveLength(2)
    },
  )
})
