import { join } from 'node:path'
import { test, expect } from '@playwright/test'
import { buildServer } from '../api/server.js'
import { KongService } from '../api/services/KongService.js'

const { DISPOSABLE_GATEWAY: url, GALLERY_DIR: directory } = process.env
test.skip(!url || !directory, 'Gallery capture requires DISPOSABLE_GATEWAY and GALLERY_DIR')

const password = crypto.randomUUID()
test.use({
  httpCredentials: { username: 'admin', password },
  viewport: { width: 1440, height: 960 },
})

test('capture the storefront gallery on disposable Kong OSS', async ({ page }, testInfo) => {
  test.skip(testInfo.config.workers !== 1, 'Run test/gallery.spec.js separately with --workers=1')
  test.setTimeout(60000)

  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  const kong = new KongService({ url, headers: {} })
  expect(await kong.info()).toMatchObject({
    version: '3.9.5',
    edition: 'community',
    database: 'postgres',
  })
  for (const path of ['/services', '/routes', '/upstreams']) {
    expect((await kong.list(path, { size: 1 })).data).toHaveLength(0)
  }

  const app = buildServer({ KONG_ADMIN_URL: url, KONGA_PASSWORD: password })
  const created = []
  async function create(path, body) {
    const { data } = await kong.write(path, 'POST', body)
    created.push(path + '/' + data.id)
    return data.id
  }
  async function capture(name) {
    await expect(page.getByRole('alert')).toHaveCount(0)
    await page.mouse.move(0, 0)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: join(directory, name + '.png'), animations: 'disabled' })
  }
  function row(name) {
    const button = page.getByRole('button', { name, exact: true })
    return page.getByRole('row').filter({ has: button })
  }

  try {
    const base = await app.listen({ host: '127.0.0.1', port: 0 })
    const upstream = await create('/upstreams', {
      name: 'checkout.example.org',
      // Passive checks allow manual health changes without sending probes.
      healthchecks: { passive: { unhealthy: { http_failures: 1 } } },
    })
    const pool = '/upstreams/' + upstream
    const targets = []
    for (const [index, zone] of ['east', 'east', 'central', 'west', 'west'].entries()) {
      const id = await create(pool + '/targets', {
        target: `192.0.2.${11 + index}:8443`,
        tags: ['checkout', zone],
      })
      targets.push(id)
    }

    const services = [
      ['checkout', 'orders'],
      ['catalog', 'products'],
      ['inventory', 'warehouse'],
      ['payments', 'billing'],
      ['shipping', 'fulfillment'],
      ['accounts', 'identity'],
    ]
    for (const [name, team] of services) {
      const id = await create('/services', {
        name,
        host: name + '.example.org',
        protocol: 'https',
        port: 443,
        tags: ['storefront', team],
      })
      if (name !== 'checkout') continue
      for (const [route, method, path] of [
        ['submit-order', 'POST', '/v1/orders'],
        ['order-history', 'GET', '/v1/orders'],
        ['preview-cart', 'GET', '/v1/cart'],
        ['update-cart', 'PATCH', '/v1/cart'],
      ]) {
        await create(`/services/${id}/routes`, {
          name: route,
          protocols: ['https'],
          hosts: ['shop.example.org'],
          methods: [method],
          paths: [path],
          strip_path: false,
          tags: ['checkout', 'v1'],
        })
      }
    }

    await page.goto(base + '/#services')
    await expect(page.locator('tbody tr')).toHaveCount(services.length)
    await expect(row('checkout')).toContainText('https://checkout.example.org:443')
    await capture('services')

    await row('checkout').getByRole('link', { name: 'Routes' }).click()
    await page.getByRole('button', { name: 'Switch to light theme' }).click()
    await page.setViewportSize({ width: 1440, height: 1140 })
    await row('submit-order').getByRole('button', { name: 'Edit' }).click()
    await page.locator('details[data-path="hosts"] > summary').click()
    await expect(page.locator('[id="hosts.0"]')).toHaveValue('shop.example.org')
    await expect(page.locator('[id="paths.0"]')).toHaveValue('/v1/orders')
    await expect(page.locator('[id="methods.0"]')).toHaveValue('POST')
    await expect(page.getByRole('button', { name: 'Save changes' })).toBeEnabled()
    await capture('route-editor')
    await page.getByRole('button', { name: 'Cancel' }).click()

    // Wait for the balancer to reflect each change before opening the health page.
    async function health() {
      const { data } = await kong.get(pool + '/health')
      return targets.map((id) => data.find((target) => target.id === id)?.health)
    }
    const expected = targets.map(() => 'HEALTHY')
    await expect.poll(health, { timeout: 10000 }).toEqual(expected)
    await kong.write(pool + '/targets/' + targets[2] + '/unhealthy', 'PUT')
    expected[2] = 'UNHEALTHY'
    await expect.poll(health, { timeout: 10000 }).toEqual(expected)

    await page.getByRole('button', { name: 'Switch to dark theme' }).click()
    await page.getByRole('link', { name: 'Upstreams' }).click()
    await row('checkout.example.org').getByRole('button', { name: 'Edit' }).click()
    await page.locator('details.advanced > summary').click()
    for (const path of ['healthchecks', 'healthchecks.passive', 'healthchecks.passive.unhealthy']) {
      await page.locator('details[data-path="' + path + '"] > summary').click()
    }
    const failures = page.locator('[id="healthchecks.passive.unhealthy.http_failures"]')
    await expect(failures).toHaveValue('1')
    await page.locator('details[data-path="healthchecks"]').evaluate((el) => {
      el.scrollIntoView({ block: 'start' })
      el.closest('.fields').scrollBy(0, -10)
    })
    await capture('health-checks')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.setViewportSize({ width: 1440, height: 960 })
    await row('checkout.example.org').getByRole('link', { name: 'Target health' }).click()
    await expect(page.getByText('HEALTHY', { exact: true })).toHaveCount(4)
    await expect(row('192.0.2.13:8443')).toContainText('UNHEALTHY')
    await capture('target-health')
  } finally {
    const failures = []
    for (const path of created.reverse()) {
      try {
        await kong.write(path, 'DELETE')
      } catch (error) {
        failures.push(error)
      }
    }
    await app.close()
    if (failures.length) throw new AggregateError(failures, 'Gallery cleanup failed')
  }
})
