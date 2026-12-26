```js
import { test, expect } from '../shop.js'

const post = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function place(api, items, coupon) {
  const res = await post(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}
// The shop has no staff login, so any client can do this. A fix will need credentials here.
const pack = (api, id) => api.post(`/api/orders/${id}/pack`)
const cancel = (api, id) => api.post(`/api/orders/${id}/cancel`)
const ordersOf = async (api) => (await api.get('/api/orders')).json()
const stockOf = async (api, sku) =>
  (await (await api.get('/api/products')).json()).find((p) => p.sku === sku).stock

const orderBox = (page) => page.getByRole('region', { name: 'Order' })

async function orderOnPage(page, quantities, coupon) {
  for (const [name, qty] of Object.entries(quantities)) await page.getByLabel(name).fill(String(qty))
  if (coupon) await page.getByLabel('Coupon').fill(coupon)
  await page.getByRole('button', { name: 'Place order' }).click()
}

test.describe('API: prices', () => {
  const cases = [
    { title: 'charges shipping below 50.00', items: [{ sku: 'lamp', qty: 1 }],
      amounts: { subtotal: 4000, discount: 0, shipping: 500, total: 4500 } },
    { title: 'charges shipping at 49.98', items: [{ sku: 'shade', qty: 2 }, { sku: 'bulb', qty: 2 }],
      amounts: { subtotal: 4998, discount: 0, shipping: 500, total: 5498 } },
    { title: 'ships free from exactly 50.00', items: [{ sku: 'lamp', qty: 1 }, { sku: 'bulb', qty: 2 }],
      amounts: { subtotal: 5000, discount: 0, shipping: 0, total: 5000 } },
    { title: 'takes 10% off with WELCOME10', items: [{ sku: 'lamp', qty: 2 }], coupon: 'WELCOME10',
      amounts: { subtotal: 8000, discount: 800, shipping: 0, total: 7200 } },
    // Current behaviour, not settled by the ticket: the threshold applies after the discount.
    { title: 'applies the free shipping threshold after the discount', items: [{ sku: 'lamp', qty: 1 }, { sku: 'bulb', qty: 2 }], coupon: 'WELCOME10',
      amounts: { subtotal: 5000, discount: 500, shipping: 500, total: 5000 } },
  ]
  for (const { title, items, coupon, amounts } of cases) {
    test(title, async ({ request }) => {
      expect(await place(request, items, coupon)).toMatchObject(amounts)
    })
  }
})

test.describe('API: ordering', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })

  test('returns and stores the order without the customer id', async ({ request }) => {
    const order = await place(request, [{ sku: 'lamp', qty: 1 }])
    expect(order).toMatchObject({ id: 1048, status: 'received', placedAt: '2026-03-05T10:00:00.000Z', items: [{ sku: 'lamp', qty: 1 }] })
    expect(order).not.toHaveProperty('customer')
    expect(await ordersOf(request)).toEqual([order])
    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toEqual(order)
  })

  test('takes all three products in one order and reduces stock', async ({ request }) => {
    await place(request, [{ sku: 'lamp', qty: 1 }, { sku: 'shade', qty: 2 }, { sku: 'bulb', qty: 10 }])
    expect(await stockOf(request, 'lamp')).toBe(4)
    expect(await stockOf(request, 'shade')).toBe(6)
    expect(await stockOf(request, 'bulb')).toBe(40)
  })

  const refused = [
    ['no items', { items: [] }],
    ['missing items', {}],
    ['an unknown product', { items: [{ sku: 'sofa', qty: 1 }] }],
    ['a product listed twice', { items: [{ sku: 'bulb', qty: 1 }, { sku: 'bulb', qty: 1 }] }],
    ['quantity 0', { items: [{ sku: 'bulb', qty: 0 }] }],
    ['quantity 11', { items: [{ sku: 'bulb', qty: 11 }] }],
    ['a fractional quantity', { items: [{ sku: 'bulb', qty: 1.5 }] }],
    ['a quantity sent as text', { items: [{ sku: 'bulb', qty: '2' }] }],
    ['an unknown coupon', { items: [{ sku: 'bulb', qty: 1 }], coupon: 'WELCOME20' }],
  ]
  for (const [title, data] of refused) {
    test(`refuses ${title}`, async ({ request }) => {
      const res = await request.post('/api/orders', { data })
      expect(res.status()).toBe(400)
      expect(await res.json()).toHaveProperty('error')
      expect(await ordersOf(request)).toEqual([])
      expect(await stockOf(request, 'bulb')).toBe(50)
    })
  }

  test('refuses a body that is not JSON', async ({ request }) => {
    const res = await request.post('/api/orders', { data: Buffer.from('{nope'), headers: { 'content-type': 'application/json' } })
    expect(res.status()).toBe(400)
  })

  test('refuses the whole order when one product is short', async ({ request }) => {
    const res = await post(request, [{ sku: 'bulb', qty: 1 }, { sku: 'lamp', qty: 6 }])
    expect(res.status()).toBe(409)
    expect(await res.json()).toEqual({ error: 'Only 5 of Desk lamp left.' })
    expect(await stockOf(request, 'bulb')).toBe(50)
    expect(await stockOf(request, 'lamp')).toBe(5)
  })

  test('does not oversell when two customers order at once', async ({ request, page }) => {
    const items = [{ sku: 'lamp', qty: 3 }]
    const results = await Promise.all([post(request, items), post(page.request, items)])
    expect(results.map((r) => r.status()).sort()).toEqual([201, 409])
    expect(await stockOf(request, 'lamp')).toBe(2)
  })
})

test.describe('API: cancelling and privacy', () => {
  const items = [{ sku: 'lamp', qty: 2 }]

  test('cancels a received order once and returns the stock once', async ({ request }) => {
    const { id } = await place(request, items)
    const res = await cancel(request, id)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'cancelled' })
    expect((await cancel(request, id)).status()).toBe(409)
    expect(await stockOf(request, 'lamp')).toBe(5)
  })

  test('does not cancel a packed order', async ({ request }) => {
    const { id } = await place(request, items)
    expect((await pack(request, id)).status()).toBe(200)
    expect((await cancel(request, id)).status()).toBe(409)
    expect(await stockOf(request, 'lamp')).toBe(3)
  })

  test('does not pack a cancelled order', async ({ request }) => {
    const { id } = await place(request, items)
    await cancel(request, id)
    expect((await pack(request, id)).status()).toBe(409)
  })

  test('hides an order from other customers', async ({ request, page }) => {
    const { id } = await place(page.request, items)
    expect((await request.get(`/api/orders/${id}`)).status()).toBe(404)
    expect((await cancel(request, id)).status()).toBe(404)
    expect(await ordersOf(request)).toEqual([])
    expect(await ordersOf(page.request)).toMatchObject([{ id, status: 'received' }])
  })

  // Expected to FAIL: anyone can pack any order, and the reply shows its contents.
  test('does not let another customer pack an order', async ({ request, page }) => {
    const { id } = await place(page.request, items)
    const res = await pack(request, id)
    expect.soft([401, 403, 404]).toContain(res.status())
    expect(await ordersOf(page.request)).toMatchObject([{ id, status: 'received' }])
  })
})

test.describe('page', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })
  test.beforeEach(async ({ page }) => { await page.goto('/') })

  test('orders all three products and shows number, total and date', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1, 'Glass shade': 1, 'Warm bulb': 2 })
    const box = orderBox(page)
    await expect(box.getByRole('heading')).toHaveText('Order 1048 received')
    await expect(box.getByText('Total 69.99')).toBeVisible()
    await expect(box.locator('time')).toHaveText('Placed on 5 March')
  })

  test('applies a coupon typed with surrounding spaces', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 2 }, '  WELCOME10 ')
    await expect(orderBox(page).getByText('Total 72.00')).toBeVisible()
  })

  test('shows why an order was refused, then clears the message', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 6 })
    await expect(page.getByRole('alert')).toHaveText('Only 5 of Desk lamp left.')
    await expect(orderBox(page)).toBeHidden()

    await orderOnPage(page, { 'Desk lamp': 1 })
    await expect(orderBox(page)).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('asks for a product when nothing is chosen', async ({ page }) => {
    await expect(page.getByLabel('Desk lamp')).toBeVisible()
    await page.getByRole('button', { name: 'Place order' }).click()
    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.')
  })

  test('places one order on a double click', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByRole('button', { name: 'Place order' }).dblclick()
    await expect(orderBox(page)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled()
    expect(await ordersOf(page.request)).toHaveLength(1)
  })

  test('cancels an order', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1 })
    const button = page.getByRole('button', { name: 'Cancel order' })
    await button.click()
    await expect(orderBox(page).getByRole('heading')).toHaveText('Order 1048 cancelled')
    await expect(button).toBeHidden()
    expect(await stockOf(page.request, 'lamp')).toBe(5)
  })

  test('explains that an order packed meanwhile cannot be cancelled', async ({ page, request }) => {
    await orderOnPage(page, { 'Desk lamp': 1 })
    await expect(orderBox(page)).toBeVisible()
    await pack(request, 1048)
    await page.getByRole('button', { name: 'Cancel order' }).click()
    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.')
    expect(await ordersOf(page.request)).toMatchObject([{ status: 'packed' }])
  })
})

test.describe('page: date near midnight', () => {
  test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/Los_Angeles' })

  test('shows the Istanbul date whatever the browser time zone', async ({ page }) => {
    await page.goto('/')
    await orderOnPage(page, { 'Desk lamp': 1 })
    await expect(orderBox(page).locator('time')).toHaveText('Placed on 6 March')
  })
})
```

I haven't run these tests; I wrote them from the source. I expect one to fail, `does not let another customer pack an order`.

**Fix first**
- **Anyone can pack any order.** `/api/orders/:id/pack` checks neither ownership nor a staff role, and order numbers are sequential. A stranger can read other people's orders and stop them from being cancelled. Once packing has a staff login, update the `pack` helper in the test file.

**Gap against the ticket, not tested**
- **A reload loses the Cancel button.** The page never loads earlier orders, so after a reload or a closed tab the customer can't cancel from the page, even though the order isn't packed. I left this untested because how it should look is a design choice.

**Questions for the product owner**
- **Free shipping with a coupon:** should the 50.00 threshold apply before or after the discount? A 50.00 basket currently costs 50.00 both with and without WELCOME10, so the coupon saves nothing. One test records the current behaviour.
- **Rounding:** the discount is rounded down, so 10% of 19.99 gives 1.99 off rather than 2.00. No test fixes this either way.
- **Zero in a quantity box:** typing `0` for one product rejects the whole order instead of skipping that product. Is that intended?
- **Coupon case:** `welcome10` is rejected. Should it be accepted?