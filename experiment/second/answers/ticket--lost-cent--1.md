```js
import { test, expect } from '../shop.js'

const post = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function place(api, items = [{ sku: 'lamp', qty: 1 }], coupon) {
  const res = await post(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stock(api) {
  const products = await (await api.get('/api/products')).json()
  return Object.fromEntries(products.map((p) => [p.sku, p.stock]))
}

async function orderInPage(page, quantities, coupon) {
  await page.goto('/')
  for (const [name, qty] of Object.entries(quantities)) await page.getByLabel(name).fill(String(qty))
  if (coupon) await page.getByLabel('Coupon').fill(coupon)
  await page.getByRole('button', { name: 'Place order' }).click()
}

const orderBox = (page) => page.getByRole('region', { name: 'Order' })
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })

test.describe('page: ordering', () => {
  test('orders all three products and shows number and total', async ({ page }) => {
    await orderInPage(page, { 'Desk lamp': 1, 'Glass shade': 1, 'Warm bulb': 2 })

    await expect(orderBox(page).getByRole('heading')).toHaveText('Order 1048 received')
    await expect(orderBox(page)).toContainText('Total 69.99')
    expect(await stock(page.request)).toEqual({ lamp: 4, shade: 7, bulb: 48 })
  })

  test('applies the coupon, ignoring spaces around it', async ({ page }) => {
    await orderInPage(page, { 'Desk lamp': 1 }, ' WELCOME10 ')

    await expect(orderBox(page)).toContainText('Total 41.00')
  })

  test('shows why an order was refused, then clears the message', async ({ page }) => {
    await orderInPage(page, { 'Desk lamp': 1 }, 'NOPE')
    await expect(page.getByRole('alert')).toHaveText('We don’t know this coupon.')
    await expect(orderBox(page)).toBeHidden()

    await page.getByLabel('Coupon').fill('')
    await page.getByRole('button', { name: 'Place order' }).click()

    await expect(orderBox(page)).toContainText('Total 45.00')
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('asks for a product when nothing is chosen', async ({ page }) => {
    await orderInPage(page, {})

    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.')
    await expect(orderBox(page)).toBeHidden()
  })

  test('a double click places only one order', async ({ page }) => {
    const sent = []
    page.on('request', (r) => { if (r.method() === 'POST') sent.push(r.url()) })
    await page.goto('/')
    await page.getByLabel('Desk lamp').fill('1')

    await page.getByRole('button', { name: 'Place order' }).dblclick()

    await expect(orderBox(page)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled()
    expect(sent).toHaveLength(1)
  })
})

test.describe('page: order date', () => {
  // Late evening UTC is already the next day in Istanbul, the zone the page formats in.
  test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' })

  test('shows the Istanbul date, whatever the browser time zone', async ({ page }) => {
    await orderInPage(page, { 'Desk lamp': 1 })

    await expect(orderBox(page).locator('time')).toHaveText('Placed on 6 March')
  })
})

test.describe('page: cancelling', () => {
  test('cancels a received order and returns the stock', async ({ page }) => {
    await orderInPage(page, { 'Desk lamp': 2 })

    await cancelButton(page).click()

    await expect(orderBox(page).getByRole('heading')).toHaveText('Order 1048 cancelled')
    await expect(cancelButton(page)).toBeHidden()
    expect((await stock(page.request)).lamp).toBe(5)
  })

  test('says so when the order was packed in the meantime', async ({ page, request }) => {
    await orderInPage(page, { 'Desk lamp': 1 })
    await expect(cancelButton(page)).toBeVisible()
    expect((await request.post('/api/orders/1048/pack')).status()).toBe(200)

    await cancelButton(page).click()

    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.')
    expect((await stock(page.request)).lamp).toBe(4)
  })

  // Expected to FAIL today: the page forgets the order on reload.
  test('can still cancel after reloading the page', async ({ page }) => {
    await orderInPage(page, { 'Desk lamp': 1 })
    await expect(cancelButton(page)).toBeVisible()

    await page.reload()

    await expect(cancelButton(page)).toBeVisible()
  })
})

test.describe('API: prices', () => {
  const cases = [
    { title: 'below 50.00 pays shipping', items: [{ sku: 'shade', qty: 2 }, { sku: 'bulb', qty: 2 }], expected: { subtotal: 4998, discount: 0, shipping: 500, total: 5498 } },
    { title: 'exactly 50.00 ships free', items: [{ sku: 'bulb', qty: 10 }], expected: { subtotal: 5000, discount: 0, shipping: 0, total: 5000 } },
    { title: 'coupon takes 10% off', items: [{ sku: 'lamp', qty: 2 }], coupon: 'WELCOME10', expected: { subtotal: 8000, discount: 800, shipping: 0, total: 7200 } },
    // The next two record choices the code makes and the ticket does not (see notes).
    { title: 'free shipping is judged after the discount', items: [{ sku: 'bulb', qty: 10 }], coupon: 'WELCOME10', expected: { subtotal: 5000, discount: 500, shipping: 500, total: 5000 } },
    { title: 'discount is rounded down to a whole cent', items: [{ sku: 'shade', qty: 1 }], coupon: 'WELCOME10', expected: { subtotal: 1999, discount: 199, shipping: 500, total: 2300 } },
  ]
  for (const { title, items, coupon, expected } of cases) {
    test(title, async ({ request }) => {
      expect(await place(request, items, coupon)).toMatchObject(expected)
    })
  }
})

test.describe('API: refused orders', () => {
  const oneEach = 'Each item must be a product we sell, listed once.'
  const range = 'Quantities go from 1 to 10.'
  const empty = 'Choose at least one product.'
  const cases = [
    { title: 'no items field', data: {}, error: empty },
    { title: 'empty list', data: { items: [] }, error: empty },
    { title: 'unknown product', data: { items: [{ sku: 'sofa', qty: 1 }] }, error: oneEach },
    { title: 'null item', data: { items: [null] }, error: oneEach },
    { title: 'product listed twice', data: { items: [{ sku: 'bulb', qty: 1 }, { sku: 'bulb', qty: 1 }] }, error: oneEach },
    ...[0, -1, 11, 1.5, '1'].map((qty) => ({ title: `quantity ${JSON.stringify(qty)}`, data: { items: [{ sku: 'bulb', qty }] }, error: range })),
    { title: 'unknown coupon', data: { items: [{ sku: 'bulb', qty: 1 }], coupon: 'NOPE' }, error: 'We don’t know this coupon.' },
    { title: 'unreadable body', data: Buffer.from('not json'), error: 'The order could not be read.' },
  ]
  for (const { title, data, error } of cases) {
    test(title, async ({ request }) => {
      const res = await request.post('/api/orders', { data })

      expect(res.status()).toBe(400)
      expect(await res.json()).toEqual({ error })
      expect(await stock(request)).toEqual({ lamp: 5, shade: 8, bulb: 50 })
    })
  }

  test('more than the stock is refused and nothing is taken', async ({ request }) => {
    const res = await post(request, [{ sku: 'bulb', qty: 1 }, { sku: 'lamp', qty: 6 }])

    expect(res.status()).toBe(409)
    expect(await res.json()).toEqual({ error: 'Only 5 of Desk lamp left.' })
    expect(await stock(request)).toEqual({ lamp: 5, shade: 8, bulb: 50 })
  })

  test('two customers cannot both buy the last lamps', async ({ page, request }) => {
    const items = [{ sku: 'lamp', qty: 3 }]

    const results = await Promise.all([post(request, items), post(page.request, items)])

    expect(results.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(2)
  })
})

test.describe('API: orders and cancelling', () => {
  test('a customer can read their order, without the customer id', async ({ request }) => {
    const order = await place(request)

    expect(order).toMatchObject({ id: 1048, status: 'received', items: [{ sku: 'lamp', qty: 1 }] })
    expect(order).not.toHaveProperty('customer')
    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toEqual(order)
    expect(await (await request.get('/api/orders')).json()).toEqual([order])
  })

  test('another customer can neither see nor cancel it', async ({ page, request }) => {
    const { id } = await place(request)

    expect((await page.request.get(`/api/orders/${id}`)).status()).toBe(404)
    expect((await page.request.post(`/api/orders/${id}/cancel`)).status()).toBe(404)
    expect(await (await page.request.get('/api/orders')).json()).toEqual([])
    expect((await (await request.get(`/api/orders/${id}`)).json()).status).toBe('received')
  })

  test('cancelling twice returns the stock only once', async ({ request }) => {
    const { id } = await place(request)

    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(409)

    expect((await stock(request)).lamp).toBe(5)
  })

  test('a packed order cannot be cancelled', async ({ request }) => {
    const { id } = await place(request)
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)

    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(409)
    expect((await (await request.get(`/api/orders/${id}`)).json()).status).toBe('packed')
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await place(request)
    await request.post(`/api/orders/${id}/cancel`)

    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(409)
  })

  test('an order that does not exist is not found', async ({ request }) => {
    expect((await request.get('/api/orders/9999')).status()).toBe(404)
    expect((await request.post('/api/orders/9999/pack')).status()).toBe(404)
    expect((await request.post('/api/orders/9999/cancel')).status()).toBe(404)
  })

  // Expected to FAIL today: pack has no permission check.
  test('a customer cannot pack someone else’s order', async ({ page, request }) => {
    const { id } = await place(request)

    const res = await page.request.post(`/api/orders/${id}/pack`)

    expect([401, 403, 404]).toContain(res.status())
  })
})
```

**Notes for the team**

I haven't run these tests; the expectations come from reading the code. Because of the `'../shop.js'` import, save the file one folder below `tests/`, for example `tests/e2e/shop.spec.js`.

**Two tests should fail, and I believe both are real problems:**
1. **Anyone can pack any order.** `/pack` skips the ownership check, and order numbers are sequential, so one customer can stop another from cancelling. There is no staff login, so the other tests call `pack` anonymously as "staff". Once staff authentication exists, those calls will need it.
2. **A reload removes the ability to cancel.** The server still has the order, but the page never asks for it again. The ticket says customers can cancel until the order is packed.

**Please confirm these, as the ticket doesn't settle them:**
- **Free shipping with a coupon:** the code checks the 50.00 limit *after* the discount. Ten bulbs cost 50.00 with or without WELCOME10, because the discount is cancelled out by shipping.
- **Rounding:** the discount is rounded down (1.99 on a 19.99 shade, not 2.00).
- **Date:** it is shown in Istanbul time and without a year. The test assumes Istanbul is intended.