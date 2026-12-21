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
    await expect(button('rate-limiting')).toBeVisible()
    page.on('dialog', (dialog) => dialog.accept())
    await button('Delete').click()
    await expect(page.getByText('No entries yet')).toBeVisible()
    await link('Services').click()
    await button('Delete').click()
    await expect(page.getByText('No entries yet')).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await context.close()
    await app.close()
  }
})
