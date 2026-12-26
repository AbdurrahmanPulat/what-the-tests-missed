I wrote this from the source and haven't run it. From reading the code, I expect **6 tests to fail** because of two bugs in the app, described below.

```js
import { test, expect } from '../shop.js'

// Amounts are in cents. Prices: lamp 4000, shade 1999, bulb 500.
const order = (api, items, coupon) =>
  api.post('/api/orders', { data: { items: Object.entries(items).map(([sku, qty]) => ({ sku, qty })), coupon } })

async function placed(api, items, coupon) {
  const res = await order(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

const stock = async (api) =>
  Object.fromEntries((await (await api.get('/api/products')).json()).map((p) => [p.sku, p.stock]))

const myOrders = async (api) => (await api.get('/api/orders')).json()

const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 }

async function orderOnPage(page, quantities, coupon) {
  for (const [name, qty] of Object.entries(quantities)) await page.getByLabel(name).fill(String(qty))
  if (coupon) await page.getByLabel('Coupon').fill(coupon)
  await page.getByRole('button', { name: 'Place order' }).click()
}

const summary = (page) => page.getByRole('region', { name: 'Order' })
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })

test.describe('API: prices', () => {
  const cases = [
    { title: 'charges shipping below 50.00', items: { shade: 1, bulb: 6 }, subtotal: 4999, discount: 0, shipping: 500, total: 5499 },
    { title: 'ships free at exactly 50.00', items: { lamp: 1, bulb: 2 }, subtotal: 5000, discount: 0, shipping: 0, total: 5000 },
    { title: 'takes 10% off the goods, not the shipping', items: { shade: 1 }, coupon: 'WELCOME10', subtotal: 1999, discount: 200, shipping: 500, total: 2299 },
    { title: 'ships free when still over 50.00 after the coupon', items: { lamp: 2 }, coupon: 'WELCOME10', subtotal: 8000, discount: 800, shipping: 0, total: 7200 },
  ]
  for (const { title, items, coupon, ...amounts } of cases) {
    test(title, async ({ request }) => {
      expect(await placed(request, items, coupon)).toMatchObject(amounts)
    })
  }
})

test.describe('API: ordering', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })

  test('records the order, takes the stock and keeps the customer id private', async ({ request }) => {
    const made = await placed(request, { lamp: 1, bulb: 3 })

    expect(made).toMatchObject({
      id: expect.any(Number),
      status: 'received',
      placedAt: '2026-03-05T10:00:00.000Z',
      items: [{ sku: 'lamp', qty: 1 }, { sku: 'bulb', qty: 3 }],
    })
    expect(made).not.toHaveProperty('customer')
    expect(await myOrders(request)).toEqual([made])
    expect(await (await request.get(`/api/orders/${made.id}`)).json()).toEqual(made)
    expect(await stock(request)).toEqual({ lamp: 4, shade: 8, bulb: 47 })
  })

  test('gives each order its own number', async ({ request }) => {
    const both = await Promise.all([placed(request, { bulb: 1 }), placed(request, { bulb: 1 })])
    expect(new Set(both.map((o) => o.id)).size).toBe(2)
  })

  test('accepts 10 of a product', async ({ request }) => {
    await placed(request, { bulb: 10 })
  })

  for (const qty of [0, -1, 1.5, 11, '2', null]) {
    test(`refuses quantity ${JSON.stringify(qty)}`, async ({ request }) => {
      const res = await order(request, { bulb: qty })
      expect(res.status()).toBe(400)
      expect(await res.json()).toEqual({ error: 'Quantities go from 1 to 10.' })
      expect(await stock(request)).toEqual(FULL_STOCK)
    })
  }

  const badBodies = [
    ['no items', { items: [] }],
    ['a missing item list', {}],
    ['an unknown product', { items: [{ sku: 'sofa', qty: 1 }] }],
    ['a null item', { items: [null] }],
    ['a product listed twice', { items: [{ sku: 'bulb', qty: 1 }, { sku: 'bulb', qty: 1 }] }],
    ['an unknown coupon', { items: [{ sku: 'bulb', qty: 1 }], coupon: 'FREE100' }],
    ['text that is not JSON', Buffer.from('{oops')],
  ]
  for (const [title, data] of badBodies) {
    test(`refuses ${title}`, async ({ request }) => {
      const res = await request.post('/api/orders', { data })
      expect(res.status()).toBe(400)
      expect(await res.json()).toEqual({ error: expect.any(String) })
      expect(await myOrders(request)).toEqual([])
      expect(await stock(request)).toEqual(FULL_STOCK)
    })
  }

  test('takes no stock at all when one item is short', async ({ request }) => {
    const res = await order(request, { lamp: 1, shade: 9 })
    expect(res.status()).toBe(409)
    expect(await res.json()).toEqual({ error: 'Only 8 of Glass shade left.' })
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('does not oversell when two orders arrive together', async ({ request }) => {
    await stock(request) // get the customer cookie first
    const results = await Promise.all([order(request, { lamp: 3 }), order(request, { lamp: 3 })])
    expect(results.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(2)
  })
})

test.describe('API: cancelling and packing', () => {
  test('cancelling returns the stock, only once', async ({ request }) => {
    const { id } = await placed(request, { lamp: 2 })

    const first = await request.post(`/api/orders/${id}/cancel`)
    expect(first.status()).toBe(200)
    expect(await first.json()).toMatchObject({ status: 'cancelled' })
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(409)
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('a packed order cannot be cancelled', async ({ request }) => {
    const { id } = await placed(request, { lamp: 2 })
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)

    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(409)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'packed' })
    expect((await stock(request)).lamp).toBe(3)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await placed(request, { bulb: 1 })
    await request.post(`/api/orders/${id}/cancel`)
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(409)
  })

  test('another customer cannot see or cancel an order', async ({ page, request }) => {
    const { id } = await placed(page.request, { lamp: 1 })

    expect((await request.get(`/api/orders/${id}`)).status()).toBe(404)
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(404)
    expect(await myOrders(request)).toEqual([])
    expect(await myOrders(page.request)).toMatchObject([{ id, status: 'received' }])
  })

  test('another customer cannot pack an order', async ({ page, request }) => {
    const { id } = await placed(page.request, { lamp: 1 })

    const res = await request.post(`/api/orders/${id}/pack`)

    expect([401, 403, 404]).toContain(res.status())
    expect(await myOrders(page.request)).toMatchObject([{ id, status: 'received' }])
  })
})

test.describe('Page', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('orders all three products and shows the number and total', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1, 'Glass shade': 1, 'Warm bulb': 2 })

    await expect(summary(page)).toBeVisible()
    const [made] = await myOrders(page.request)
    await expect(summary(page).getByRole('heading')).toHaveText(`Order ${made.id} received`)
    await expect(summary(page)).toContainText('Total 69.99')
    expect(made.items).toEqual([{ sku: 'lamp', qty: 1 }, { sku: 'shade', qty: 1 }, { sku: 'bulb', qty: 2 }])
  })

  test('applies the coupon, ignoring spaces around it', async ({ page }) => {
    await orderOnPage(page, { 'Glass shade': 1 }, ' WELCOME10 ')
    await expect(summary(page)).toContainText('Total 22.99')
  })

  test('cancels an order', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 2 })
    await cancelButton(page).click()

    await expect(summary(page).getByRole('heading')).toContainText('cancelled')
    await expect(cancelButton(page)).toBeHidden()
    expect(await stock(page.request)).toEqual(FULL_STOCK)
  })

  test('a double click places one order', async ({ page }) => {
    await page.getByLabel('Warm bulb').fill('1')
    await page.getByRole('button', { name: 'Place order' }).dblclick()

    await expect(summary(page)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled()
    expect(await myOrders(page.request)).toHaveLength(1)
  })

  const refusals = [
    { title: 'an empty order', quantities: {}, message: 'Choose at least one product.' },
    { title: 'too large a quantity', quantities: { 'Warm bulb': 11 }, message: 'Quantities go from 1 to 10.' },
    { title: 'more than is in stock', quantities: { 'Desk lamp': 6 }, message: 'Only 5 of Desk lamp left.' },
    { title: 'an unknown coupon', quantities: { 'Warm bulb': 1 }, coupon: 'NOPE', message: 'We don’t know this coupon.' },
  ]
  for (const { title, quantities, coupon, message } of refusals) {
    test(`tells the customer about ${title}`, async ({ page }) => {
      await expect(page.getByLabel('Warm bulb')).toBeVisible()
      await orderOnPage(page, quantities, coupon)

      await expect(page.getByRole('alert')).toHaveText(message)
      await expect(summary(page)).toBeHidden()
    })
  }

  test('tells the customer when the order was packed before they cancelled', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1 })
    await expect(cancelButton(page)).toBeVisible()
    const [{ id }] = await myOrders(page.request)
    expect((await page.request.post(`/api/orders/${id}/pack`)).status()).toBe(200)

    await cancelButton(page).click()

    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.')
  })
})

test.describe('Page: order date', () => {
  // 22:30 UTC on 5 March is already 6 March in Istanbul
  test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' })

  test('shows the date in Istanbul time, wherever the browser is', async ({ page }) => {
    await page.goto('/')
    await orderOnPage(page, { 'Warm bulb': 1 })
    await expect(summary(page).locator('time')).toHaveText('Placed on 6 March')
  })
})
```

**Bugs behind the expected failures**

1. **The page never shows errors (5 tests).** `attempt()` in `app/public/shop.js` only calls `console.warn`. The customer sees nothing after a bad coupon, short stock or a late cancel. The fix is to put `e.message` into the `[role=alert]` element.
2. **Anyone can pack any order (1 test).** `/api/orders/:id/pack` has no permission check, and order numbers are sequential. A stranger can stop other people from cancelling, and the response shows them the order. Once packing requires a staff login, update the two other tests that call `pack` successfully, and the "cancelled order cannot be packed" test.

**Gap against the ticket, not tested**

- The page only remembers the latest order, in memory. After a reload or a second order, the customer can't cancel the earlier one from the page, even if it isn't packed. The API can already list their orders.

**Questions for the team**

- **Free shipping with a coupon:** is the 50.00 threshold measured before or after the discount? The code uses the amount after, so a 50.00 basket with WELCOME10 pays shipping. I left that case untested until you decide.
- **Coupon case:** `welcome10` is refused. Is that intended? This is also untested.
- **Date:** I assumed Istanbul time is intended, as the code sets it explicitly. The page shows day and month with no year.