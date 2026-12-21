import { test, expect } from '@playwright/test'
import { buildServer } from '../api/server.js'
import { collections } from '../api/entities.js'

const service = () => ({ id: crypto.randomUUID(), host: 'example.org' })
function upload(page, services) {
  const data = Object.fromEntries(Object.keys(collections).map((key) => [key, []]))
  data.services = services
  const file = { format: 'konga-reborn/1', kong_node_name: 'Source', kong_workspace: 'west', data }
  return page.getByLabel('Snapshot file').setInputFiles({
    name: 'snapshot.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(file)),
  })
}

async function withSnapshots(browser, handle, check) {
  const password = crypto.randomUUID()
  const nodes = ['West', 'East'].map((name) => ({
    name,
    workspace: name.toLowerCase(),
    kong_admin_url: 'https://gateway.example.org',
  }))
  const transport = async (url, options) => {
    const { pathname } = new URL(url)
    if (pathname === '/')
      return Response.json({
        version: '3.9.5',
        configuration: { database: 'postgres', role: 'traditional' },
      })
    if (pathname === '/status') return Response.json({ server: { total_requests: 1 } })
    return handle(pathname, options)
  }
  const app = buildServer(
    { KONGA_PASSWORD: password, KONGA_NODES: JSON.stringify(nodes) },
    { transport },
  )
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  const context = await browser.newContext({ httpCredentials: { username: 'admin', password } })
  try {
    const page = await context.newPage()
    await page.goto(base)
    const gateway = page.getByRole('combobox', { name: 'Gateway' })
    const east = gateway.locator('option').filter({ hasText: 'East' })
    await gateway.selectOption(await east.getAttribute('value'))
    await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled()
    await page.getByRole('link', { name: 'Snapshots', exact: true }).click()
    await expect(page.getByText(/Destination East \/ east/)).toBeVisible()
    await check(page, gateway)
  } finally {
    await context.close()
    await app.close()
  }
}

test('import retains the workspace and confirmed progress through a failed second POST', async ({
  browser,
}) => {
  const gate = Promise.withResolvers()
  const writes = []
  const handle = async (path, { method, body }) => {
    if (method !== 'POST') return Response.json({ data: [] })
    const entry = JSON.parse(body)
    writes.push([path, entry.id])
    if (writes.length === 2) {
      await gate.promise
      return Response.json(service(), { status: 201 })
    }
    return Response.json(entry, { status: 201 })
  }
  await withSnapshots(browser, handle, async (page, gateway) => {
    const services = [service(), service(), service()]
    const start = page.getByRole('button', { name: 'Import into East' })
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true })
    const status = page.locator('.snapshots [role="status"]')
    const confirmation = []
    page.on('dialog', async (dialog) => {
      confirmation.push(dialog.message())
      await dialog.accept()
    })
    try {
      await upload(page, services)
      await expect(status).toHaveText('3 entries from Source / west')
      await start.click()
      await expect.poll(() => writes.length).toBe(2)
      expect(confirmation[0]).toContain('Source / west')
      expect(confirmation[0]).toContain('East / east')
      await expect(status).toContainText('Created 1 of 3 on East / east')
      await expect(refresh).toBeDisabled()
      await expect(gateway).toBeDisabled()
      await expect(start).toBeDisabled()
      await expect(page.getByLabel('Snapshot file')).toBeDisabled()
      await page
        .locator('nav a')
        .filter({ hasText: /^Services$/ })
        .dispatchEvent('click')
      await expect(status).toContainText('Created 1 of 3 on East / east')
    } finally {
      gate.resolve()
    }
    const result = page.locator('.snapshots [role="alert"]')
    await expect(result).toContainText('Created 1 of 3 on East / east')
    await expect(result).toContainText('Stopped at services')
    await expect(result).toContainText(services[1].id)
    await expect(result).toContainText('No writes were rolled back.')
    await expect(start).toBeDisabled()
    await expect(refresh).toBeEnabled()
    await expect(gateway).toBeEnabled()
    expect(writes).toEqual(services.slice(0, 2).map(({ id }) => ['/east/services', id]))
    const next = service()
    await upload(page, [next])
    await start.click()
    await expect(status).toContainText('Import complete. Created 1 of 1 on East / east')
    await expect(result).toHaveCount(0)
    expect(writes.at(-1)).toEqual(['/east/services', next.id])
  })
})

test('invalid export is rejected before download and a corrected export succeeds', async ({
  browser,
}) => {
  const entry = service()
  let duplicate = true
  const handle = (path) => {
    if (path !== '/east/services') return Response.json({ data: [] })
    return Response.json({ data: duplicate ? [entry, entry] : [entry] })
  }
  await withSnapshots(browser, handle, async (page) => {
    const start = page.getByRole('button', { name: 'Download snapshot' })
    const downloads = []
    page.on('download', (download) => downloads.push(download))
    await start.click()
    await expect(page.locator('.snapshots [role="alert"]')).toContainText('Duplicate ID in services')
    expect(downloads).toHaveLength(0)
    duplicate = false
    const completed = page.waitForEvent('download')
    await start.click()
    await completed
    await expect(page.locator('.snapshots [role="status"]')).toHaveText('Exported 1 entries')
    expect(downloads).toHaveLength(1)
  })
})

test('overflowing numbers in a snapshot block import before any write', async ({ browser }) => {
  let writes = 0
  await withSnapshots(
    browser,
    (_path, options) => {
      if (options.method !== 'GET') writes++
      return Response.json({ data: [] })
    },
    async (page) => {
      const data = Object.fromEntries(Object.keys(collections).map((key) => [key, []]))
      data.services = [service(), { ...service(), port: 'overflow' }]
      const text = JSON.stringify({ format: 'konga-reborn/1', data }).replace('"overflow"', '1e999')
      await page.getByLabel('Snapshot file').setInputFiles({
        name: 'overflow.json',
        mimeType: 'application/json',
        buffer: Buffer.from(text),
      })
      await expect(page.getByRole('alert')).toContainText('Number out of range')
      await expect(page.getByRole('button', { name: 'Import into East' })).toBeDisabled()
      expect(writes).toBe(0)
    },
  )
})
