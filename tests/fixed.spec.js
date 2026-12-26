import http from 'node:http'
import { test, expect } from './shop.js'

for (const pause of [0, 150, 400]) {
  test(`two clicks ${pause} ms apart make one order`, async ({ page }) => {
    await page.goto('/')
    await page.getByLabel('Warm bulb').fill('1')
    const button = page.getByRole('button', { name: 'Place order' }), { x, y, width, height } = await button.boundingBox()
    // The mouse clicks whatever is there. button.click() would wait until the button works again.
    await page.mouse.click(x + width / 2, y + height / 2)
    await page.waitForTimeout(pause)
    await page.mouse.click(x + width / 2, y + height / 2)
    await expect(page.getByRole('heading', { name: 'received' })).toBeVisible()
    await expect(button).toBeEnabled()
    expect(await (await page.request.get('/api/orders')).json()).toHaveLength(1)
  })
}

test('a second order is possible after the first', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Warm bulb').fill('1')
  for (const id of [1048, 1049]) {
    await page.getByRole('button', { name: 'Place order' }).click()
    await expect(page.getByRole('heading', { name: `Order ${id} received` })).toBeVisible()
  }
})

test('a quantity of 1.5 is refused with a message from the shop', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Warm bulb').fill('1.5')
  await page.getByRole('button', { name: 'Place order' }).click()
  await expect(page.getByRole('alert')).toHaveText('Quantities go from 1 to 10.')
  expect(await (await page.request.get('/api/orders')).json()).toEqual([])
})

test('a malformed address gets 404 and the shop stays open', async ({ baseURL, request }) => {
  const status = await new Promise((done, fail) => http.get({ port: new URL(baseURL).port, host: '127.0.0.1', path: '//', timeout: 3000 }, (res) => done(res.resume().statusCode)).on('error', fail).on('timeout', function () { this.destroy(new Error('The shop does not answer')) }))
  expect(status).toBe(404)
  expect((await request.get('/api/products')).status()).toBe(200)
})
