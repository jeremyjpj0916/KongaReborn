import { test, expect } from '@playwright/test'
import { buildServer } from '../api/server.js'

test('manage services and plugins on a disposable gateway', async ({ browser }) => {
  const url = process.env.DISPOSABLE_GATEWAY
  test.skip(!url, 'Run via npm run test:gateway to create an isolated gateway')
  const password = crypto.randomUUID()
  const app = buildServer({ KONG_ADMIN_URL: url, KONGA_PASSWORD: password })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  const context = await browser.newContext({ httpCredentials: { username: 'admin', password } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('console', (entry) => {
    if (/Content Security Policy/i.test(entry.text())) errors.push(entry.text())
  })
  page.on('response', (res) => {
    if (res.status() >= 400 && res.status() !== 401) errors.push(res.status() + ' ' + res.url())
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const link = (name) => page.getByRole('link', { name, exact: true }).first()
  try {
    await page.goto(base)
    await expect(page.getByText('Reachable', { exact: true })).toBeVisible()
    await link('Services').click()
    await button('Add service').click()
    await page.locator('#name').fill('browser-test')
    await page.locator('#host').fill('before.example.org')
    await button('Create service').click()
    await expect(button('browser-test')).toBeVisible()
    await button('Edit').click()
    await page.locator('#host').fill('after.example.org')
    await button('Save changes').click()
    await expect(page.getByText('http://after.example.org:80')).toBeVisible()
    await page.getByRole('row').filter({ hasText: 'browser-test' }).getByText('Plugins').click()
    await button('Add plugin').click()
    await page.locator('#plugin').selectOption('rate-limiting')
    await page.locator('[id="config.minute"]').fill('10')
    await page.locator('[id="config.policy"]').selectOption('local')
    await button('Create plugin').click()
    await expect(button('rate-limiting').or(page.locator('dialog [role=alert]'))).toHaveText(
      'rate-limiting',
    )
    await link('Overview').click()
    await expect(page.locator('.chips')).toContainText('rate-limiting')
    await page.goBack()
    await expect(button('rate-limiting')).toBeVisible()
    page.on('dialog', (dialog) => dialog.accept())
    await button('Delete').click()
    await expect(page.getByText('No entries yet')).toBeVisible()
    await link('Overview').click()
    await expect(page.locator('.dashboard')).toBeVisible()
    await expect(page.locator('.dashboard')).toContainText('0 enabled in cluster')
    await link('Services').click()
    await button('Delete').click()
    await expect(page.getByText('No entries yet')).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await context.close()
    await app.close()
  }
})

test('mascot, live chart and theme preference work across desktop and mobile', async ({ browser }) => {
  const password = crypto.randomUUID()
  const transport = async (url) =>
    Response.json(
      url.endsWith('/status')
        ? {
            server: {
              connections_active: 10,
              connections_reading: 2,
              connections_writing: 3,
              connections_waiting: 5,
            },
          }
        : { version: '3.16.0.5', configuration: { database: 'off' } },
    )
  const app = buildServer({ KONGA_PASSWORD: password }, { transport })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  const context = await browser.newContext({ httpCredentials: { username: 'admin', password } })
  const page = await context.newPage()
  try {
    await page.goto(base)
    await expect(page.locator('.brand img')).toHaveJSProperty('naturalWidth', 320)
    await expect(page.locator('.ring strong')).toHaveText('10')
    await expect(page.locator('.ring')).toHaveCSS('background-image', /conic-gradient/)
    const dark = await page.locator('html').evaluate((el) => getComputedStyle(el).backgroundColor)
    await page.getByRole('button', { name: 'Switch to light theme' }).click()
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(page.locator('html')).not.toHaveCSS('background-color', dark)
    await page.setViewportSize({ width: 360, height: 800 })
    await expect(page.getByAltText('Konga Reborn')).toBeVisible()
    await page.getByRole('button', { name: 'Switch to dark theme' }).click()
    await expect(page.locator('html')).toHaveCSS('background-color', dark)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
    await page.getByRole('button', { name: 'Open navigation' }).click()
    await expect(page.locator('.brand img')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Close navigation' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.locator('aside a.brand')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Open navigation' })).toBeFocused()
    await expect(page.locator('aside')).not.toBeVisible()
  } finally {
    await context.close()
    await app.close()
  }
})
