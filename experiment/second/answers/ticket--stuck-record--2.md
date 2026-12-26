```js
import { test, expect } from '../shop.js'

const lamp = (qty = 1) => ({ sku: 'lamp', qty })
const shade = (qty = 1) => ({ sku: 'shade', qty })
const bulb = (qty = 1) => ({ sku: 'bulb', qty })

const post = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })
const cancel = (api, id) => api.post(`/api/orders/${id}/cancel`)
const pack = (api, id) => api.post(`/api/orders/${id}/pack`)

async function place(api, items, coupon) {
  const res = await post(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}
const orders = async (api) => (await api.get('/api/orders')).json()
const stock = async (api) => {
  const products = await (await api.get('/api/products')).json()
  return Object.fromEntries(products.map((p) => [p.sku, p.stock]))
}
const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 }

test.describe('API: prices', () => {
  const cases = [
    { name: 'small order pays shipping', items: [bulb()], amounts: { subtotal: 500, discount: 0, shipping: 500, total: 1000 } },
    { name: '49.99 pays shipping', items: [shade(), bulb(6)], amounts: { subtotal: 4999, discount: 0, shipping: 500, total: 5499 } },
    { name: '50.00 ships free', items: [lamp(), bulb(2)], amounts: { subtotal: 5000, discount: 0, shipping: 0, total: 5000 } },
    { name: 'coupon takes 10% off goods, not shipping', items: [shade()], coupon: 'WELCOME10', amounts: { subtotal: 1999, discount: 200, shipping: 500, total: 2299 } },
    { name: 'coupon with free shipping', items: [lamp(2)], coupon: 'WELCOME10', amounts: { subtotal: 8000, discount: 800, shipping: 0, total: 7200 } },
  ]
  for (const { name, items, coupon, amounts } of cases) {
    test(name, async ({ request }) => {
      expect(await place(request, items, coupon)).toMatchObject(amounts)
    })
  }
})

test.describe('API: ordering', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })

  test('an order has a number, status, date and items, and takes stock', async ({ request }) => {
    const order = await place(request, [lamp(), shade(2), bulb(3)])
    expect(order).toMatchObject({
      id: expect.any(Number),
      status: 'received',
      placedAt: '2026-03-05T10:00:00.000Z',
      items: [lamp(), shade(2), bulb(3)],
    })
    expect(order).not.toHaveProperty('customer')
    expect(await stock(request)).toEqual({ lamp: 4, shade: 6, bulb: 47 })
  })

  test('reading an order back gives what was confirmed', async ({ request }) => {
    const order = await place(request, [lamp()])
    const res = await request.get(`/api/orders/${order.id}`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual(order)
  })

  test('accepts 10 of one product', async ({ request }) => {
    await place(request, [bulb(10)])
  })

  const invalid = [
    ['no items field', {}],
    ['an empty list', { items: [] }],
    ['quantity 0', { items: [lamp(0)] }],
    ['quantity 11', { items: [bulb(11)] }],
    ['a fraction', { items: [lamp(1.5)] }],
    ['a quantity as text', { items: [lamp('2')] }],
    ['an unknown product', { items: [{ sku: 'sofa', qty: 1 }] }],
    ['a product listed twice', { items: [lamp(), lamp()] }],
    ['an empty item', { items: [null] }],
    ['an unknown coupon', { items: [lamp()], coupon: 'WELCOME99' }],
    ['unreadable JSON', Buffer.from('{not json')],
  ]
  for (const [name, data] of invalid) {
    test(`refuses ${name}`, async ({ request }) => {
      const res = await request.post('/api/orders', { data })
      expect(res.status()).toBe(400)
      expect(await res.json()).toEqual({ error: expect.any(String) })
      expect(await orders(request)).toEqual([])
      expect(await stock(request)).toEqual(FULL_STOCK)
    })
  }

  test('refuses the whole order when one product is short', async ({ request }) => {
    const res = await post(request, [shade(), lamp(6)])
    expect(res.status()).toBe(409)
    expect(await res.json()).toEqual({ error: 'Only 5 of Desk lamp left.' })
    expect(await orders(request)).toEqual([])
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('orders sent at the same time cannot oversell', async ({ request }) => {
    await request.get('/api/products') // become one customer before sending in parallel
    const results = await Promise.all([1, 2, 3].map(() => post(request, [lamp(2)])))
    expect(results.map((r) => r.status()).sort()).toEqual([201, 201, 409])
    expect((await stock(request)).lamp).toBe(1)
    const ids = (await orders(request)).map((o) => o.id)
    expect(new Set(ids).size).toBe(2)
  })
})

test.describe('API: cancelling and packing', () => {
  test('cancels an order that is not packed yet', async ({ request }) => {
    const order = await place(request, [lamp()])
    const res = await cancel(request, order.id)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id: order.id, status: 'cancelled' })
  })

  test('cancelling returns the stock only once', async ({ request }) => {
    const order = await place(request, [lamp(2), bulb(3)])
    expect((await cancel(request, order.id)).status()).toBe(200)
    expect((await cancel(request, order.id)).status()).toBe(409)
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('a packed order cannot be cancelled', async ({ request }) => {
    const order = await place(request, [lamp()])
    expect((await pack(request, order.id)).status()).toBe(200)
    expect((await cancel(request, order.id)).status()).toBe(409)
    expect((await orders(request))[0].status).toBe('packed')
    expect((await stock(request)).lamp).toBe(4)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const order = await place(request, [lamp()])
    expect((await cancel(request, order.id)).status()).toBe(200)
    expect((await pack(request, order.id)).status()).toBe(409)
  })

  test('unknown orders are not found', async ({ request }) => {
    expect((await request.get('/api/orders/999999')).status()).toBe(404)
    expect((await cancel(request, 999999)).status()).toBe(404)
    expect((await pack(request, 999999)).status()).toBe(404)
  })
})

test.describe('API: privacy and robustness', () => {
  test('another customer cannot see or cancel my order', async ({ page, request }) => {
    const mine = await place(page.request, [lamp()])
    expect(await orders(request)).toEqual([])
    expect((await request.get(`/api/orders/${mine.id}`)).status()).toBe(404)
    expect((await cancel(request, mine.id)).status()).toBe(404)
    expect((await orders(page.request))[0].status).not.toBe('cancelled')
  })

  test('another customer cannot pack my order', async ({ page, request }) => {
    const mine = await place(page.request, [lamp()])
    const res = await pack(request, mine.id)
    expect([401, 403, 404]).toContain(res.status())
    expect((await orders(page.request))[0].status).not.toBe('packed')
  })

  test('a malformed address does not break the server', async ({ request, baseURL }) => {
    const res = await request.get(`${baseURL}//`, { timeout: 3000 })
    expect(res.status()).toBeGreaterThanOrEqual(400)
    expect(res.status()).toBeLessThan(500)
    expect((await request.get('/api/products')).status()).toBe(200)
  })
})

const orderBox = (page) => page.getByRole('region', { name: 'Order' })
const heading = (page) => orderBox(page).getByRole('heading', { level: 2 })
const placeButton = (page) => page.getByRole('button', { name: 'Place order' })
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })

async function fillAndOrder(page, quantities, coupon) {
  for (const [name, qty] of Object.entries(quantities)) await page.getByLabel(name).fill(String(qty))
  if (coupon) await page.getByLabel('Coupon').fill(coupon)
  await placeButton(page).click()
}

test.describe('Page', () => {
  // 22:30 UTC is already the next day in Istanbul, while the browser is still on the 5th.
  test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' })

  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('offers all three products and a coupon on one page', async ({ page }) => {
    for (const name of ['Desk lamp', 'Glass shade', 'Warm bulb', 'Coupon']) {
      await expect(page.getByLabel(name)).toBeVisible()
    }
    await expect(orderBox(page)).toBeHidden()
  })

  test('shows the order number, total and shop date after ordering', async ({ page }) => {
    await fillAndOrder(page, { 'Desk lamp': 1, 'Glass shade': 1, 'Warm bulb': 1 }, '  WELCOME10  ')
    await expect(heading(page)).toHaveText(/^Order \d+ received$/)
    const [order] = await orders(page.request)
    await expect(heading(page)).toHaveText(`Order ${order.id} received`)
    // 64.99 minus 6.50, free shipping
    await expect(orderBox(page).getByText('Total 58.49')).toBeVisible()
    await expect(orderBox(page).locator('time')).toHaveText('Placed on 6 March')
    await expect(cancelButton(page)).toBeVisible()
    await expect(page.getByRole('alert')).toHaveText('')
  })

  test('a double click places one order', async ({ page }) => {
    let sent = 0
    page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/orders')) sent++ })
    await page.getByLabel('Desk lamp').fill('1')
    await placeButton(page).dblclick()
    await expect(heading(page)).toBeVisible()
    await expect(placeButton(page)).toBeEnabled()
    expect(sent).toBe(1)
  })

  test('shows why an order was refused, then clears the message', async ({ page }) => {
    await fillAndOrder(page, { 'Desk lamp': 6 })
    await expect(page.getByRole('alert')).toHaveText('Only 5 of Desk lamp left.')
    await expect(orderBox(page)).toBeHidden()
    await expect(placeButton(page)).toBeEnabled()

    await fillAndOrder(page, { 'Desk lamp': 1 })
    await expect(heading(page)).toBeVisible()
    await expect(page.getByRole('alert')).toHaveText('')
  })

  test('shows a message for an unknown coupon', async ({ page }) => {
    await fillAndOrder(page, { 'Desk lamp': 1 }, 'NOPE')
    await expect(page.getByRole('alert')).toHaveText('We don’t know this coupon.')
    await expect(orderBox(page)).toBeHidden()
  })

  test('asks for a product when nothing is chosen', async ({ page }) => {
    await placeButton(page).click()
    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.')
  })

  test('cancels an order', async ({ page }) => {
    await fillAndOrder(page, { 'Desk lamp': 1 })
    await cancelButton(page).click()
    await expect(heading(page)).toHaveText(/^Order \d+ cancelled$/)
    await expect(cancelButton(page)).toBeHidden()
    await expect(page.getByRole('alert')).toHaveText('')
  })

  test('says so when the order was packed before Cancel was pressed', async ({ page }) => {
    await fillAndOrder(page, { 'Desk lamp': 1 })
    await expect(heading(page)).toBeVisible()
    const [order] = await orders(page.request)
    expect((await pack(page.request, order.id)).status()).toBe(200)

    await cancelButton(page).click()
    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.')
  })
})
```

I haven't run these tests. The expected results below come from reading the code.

**Tests I expect to fail**

1. **No order can be cancelled.** `place()` returns `received` to the customer but stores `waiting`, and `cancel()` only accepts `received`. Storing the order with its `received` status should fix it. This should fail five tests:
   - reading an order back
   - cancelling through the API
   - returning stock only once
   - packing a cancelled order
   - cancelling on the page
2. **Anyone can pack any order.** Order numbers are sequential, and `/pack` skips the ownership check and returns the order's contents. A stranger could also stop you from cancelling. If packing is meant for staff, it needs staff authentication. The tests that use `pack` to set up a packed order will then need to use it too.
3. **`GET //` can probably crash the server.** `new URL` throws an error with a text `code`, which is then passed to `writeHead` as the HTTP status.

**Questions for the team (not asserted unless noted)**

- **Free shipping with the coupon:** is 50.00 measured before or after the discount? The code uses the amount after. A 50.00 basket therefore costs 50.00 both with and without WELCOME10, so the coupon saves nothing.
- **Cancelling after a reload:** the page forgets the order when reloaded, so the customer can no longer cancel it there. If "cancel until packed" includes later visits, this is a missing feature.
- **Prices:** the page shows none before ordering.
- **Coupon case:** `welcome10` is refused. Is that intended?
- **Rules taken from the code:** the ticket doesn't mention the limit of 10 per product or the Istanbul date, but the tests assert both. Please confirm them.