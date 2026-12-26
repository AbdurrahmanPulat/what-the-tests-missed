```js
// Written from the rules and the source. It has not been run.
import { test, expect } from '../shop.js'

const item = (sku, qty) => ({ sku, qty })
const place = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function placed(api, items, coupon) {
  const res = await place(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function refused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.stringMatching(/\S/) })
}

async function stock(api) {
  const products = await (await api.get('/api/products')).json()
  return Object.fromEntries(products.map((p) => [p.sku, p.stock]))
}

const orders = async (api) => (await api.get('/api/orders')).json()
const full = { lamp: 5, shade: 8, bulb: 50 }

const region = (page) => page.getByRole('region', { name: 'Order' })
const press = (page) => page.getByRole('button', { name: 'Place order' }).click()

async function fillOrder(page, quantities, coupon) {
  await page.goto('/')
  for (const [name, qty] of Object.entries(quantities)) await page.getByLabel(name).fill(String(qty))
  if (coupon) await page.getByLabel('Coupon').fill(coupon)
}

test.describe('API: products and placing an order', () => {
  test('lists the products with prices in cents and stock', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('saves the order as received and takes every item from stock', async ({ request }) => {
    const items = [item('lamp', 2), item('shade', 3), item('bulb', 4)]
    const order = await placed(request, items)
    expect(order).toEqual({
      id: expect.any(Number), status: 'received', placedAt: expect.any(String), items,
      subtotal: 15997, discount: 0, shipping: 0, total: 15997,
    })

    const saved = await request.get(`/api/orders/${order.id}`)
    expect(saved.status()).toBe(200)
    expect(await saved.json()).toEqual(order)
    expect(await orders(request)).toEqual([order])
    expect(await stock(request)).toEqual({ lamp: 3, shade: 5, bulb: 46 })
  })

  test('keeps each order separately', async ({ request }) => {
    const first = await placed(request, [item('lamp', 1)])
    const second = await placed(request, [item('bulb', 1)])
    expect(second.id).not.toBe(first.id)
    const list = await orders(request)
    expect(list).toHaveLength(2)
    expect(list).toEqual(expect.arrayContaining([first, second]))
  })

  for (const qty of [1, 10]) {
    test(`accepts a quantity of ${qty}`, async ({ request }) => {
      await placed(request, [item('bulb', qty)])
      expect((await stock(request)).bulb).toBe(50 - qty)
    })
  }

  const invalid = {
    'quantity 0': { items: [item('bulb', 0)] },
    'quantity 11': { items: [item('bulb', 11)] },
    'negative quantity': { items: [item('bulb', -1)] },
    'fractional quantity': { items: [item('bulb', 1.5)] },
    'quantity as text': { items: [item('bulb', '2')] },
    'missing quantity': { items: [{ sku: 'bulb' }] },
    'no items field': {},
    'empty items': { items: [] },
    'items not a list': { items: 'bulb' },
    'null item': { items: [null] },
    'unknown product': { items: [item('sofa', 1)] },
    'one bad item among good ones': { items: [item('lamp', 1), item('bulb', 11)] },
    'unknown coupon': { items: [item('lamp', 1)], coupon: 'WELCOME20' },
  }
  for (const [name, data] of Object.entries(invalid)) {
    test(`refuses with 400: ${name}`, async ({ request }) => {
      await refused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(full)
      expect(await orders(request)).toEqual([])
    })
  }

  test('refuses a body that cannot be read with 400', async ({ request }) => {
    await refused(await request.post('/api/orders', { data: Buffer.from('{not json') }), 400)
    expect(await stock(request)).toEqual(full)
  })

  test('refuses more than the stock with 409 and takes nothing', async ({ request }) => {
    await refused(await place(request, [item('bulb', 3), item('lamp', 6)]), 409)
    expect(await stock(request)).toEqual(full)
    expect(await orders(request)).toEqual([])
  })

  test('sells the whole stock and then no more', async ({ request }) => {
    await placed(request, [item('lamp', 5)])
    await refused(await place(request, [item('lamp', 1)]), 409)
    expect((await stock(request)).lamp).toBe(0)
  })

  test('gives the last item to only one of two customers', async ({ request, playwright, baseURL }) => {
    const other = await playwright.request.newContext({ baseURL })
    await placed(request, [item('lamp', 4)])
    await other.get('/api/products')

    const answers = await Promise.all([request, other].map((api) => place(api, [item('lamp', 1)])))
    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
    await other.dispose()
  })
})

test.describe('API: price', () => {
  const cases = [
    { name: 'charges shipping just under 50.00', items: [item('shade', 1), item('bulb', 6)], amounts: [4999, 0, 500, 5499] },
    { name: 'ships free at exactly 50.00', items: [item('lamp', 1), item('bulb', 2)], amounts: [5000, 0, 0, 5000] },
    { name: 'judges free shipping after the discount and never discounts shipping', items: [item('lamp', 1), item('bulb', 2)], coupon: 'WELCOME10', amounts: [5000, 500, 500, 5000] },
    { name: 'charges shipping when the discounted items are just under 50.00', items: [item('lamp', 1), item('bulb', 3)], coupon: 'WELCOME10', amounts: [5500, 550, 500, 5450] },
    { name: 'ships free when the discounted items are over 50.00', items: [item('lamp', 1), item('bulb', 4)], coupon: 'WELCOME10', amounts: [6000, 600, 0, 5400] },
    { name: 'rounds a discount up to the nearest cent', items: [item('shade', 1)], coupon: 'WELCOME10', amounts: [1999, 200, 500, 2299] },
    { name: 'rounds a discount down to the nearest cent', items: [item('shade', 8)], coupon: 'WELCOME10', amounts: [15992, 1599, 0, 14393] },
  ]
  for (const { name, items, coupon, amounts } of cases) {
    test(name, async ({ request }) => {
      const [subtotal, discount, shipping, total] = amounts
      const order = await placed(request, items, coupon)
      expect(order).toMatchObject({ subtotal, discount, shipping, total })
      expect(await (await request.get(`/api/orders/${order.id}`)).json()).toMatchObject({ subtotal, discount, shipping, total })
    })
  }
})

test.describe('API: after the order', () => {
  test('cancelling a received order puts every item back', async ({ request }) => {
    const order = await placed(request, [item('lamp', 2), item('bulb', 7)])
    const res = await request.post(`/api/orders/${order.id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual({ ...order, status: 'cancelled' })
    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toEqual({ ...order, status: 'cancelled' })
    expect(await stock(request)).toEqual(full)
  })

  test('cannot cancel twice or restock twice', async ({ request }) => {
    const order = await placed(request, [item('lamp', 2)])
    expect((await request.post(`/api/orders/${order.id}/cancel`)).status()).toBe(200)
    await refused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect(await stock(request)).toEqual(full)
  })

  test('the warehouse packs any order, which then cannot be cancelled', async ({ request, playwright, baseURL }) => {
    const warehouse = await playwright.request.newContext({ baseURL })
    const order = await placed(request, [item('lamp', 2)])

    const packed = await warehouse.post(`/api/orders/${order.id}/pack`)
    expect(packed.status()).toBe(200)
    expect(await packed.json()).toEqual({ ...order, status: 'packed' })

    await refused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toEqual({ ...order, status: 'packed' })
    expect((await stock(request)).lamp).toBe(3)
    await warehouse.dispose()
  })

  test('does not pack a cancelled order', async ({ request }) => {
    const order = await placed(request, [item('lamp', 1)])
    await request.post(`/api/orders/${order.id}/cancel`)
    await refused(await request.post(`/api/orders/${order.id}/pack`), 409)
    expect((await (await request.get(`/api/orders/${order.id}`)).json()).status).toBe('cancelled')
  })

  test('sets a cookie on the first request', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.headers()['set-cookie']).toBeTruthy()
    expect((await request.storageState()).cookies).toHaveLength(1)
  })

  test('hides an order from other customers', async ({ request, playwright, baseURL }) => {
    const other = await playwright.request.newContext({ baseURL })
    const order = await placed(request, [item('lamp', 1)])

    await refused(await other.get(`/api/orders/${order.id}`), 404)
    await refused(await other.post(`/api/orders/${order.id}/cancel`), 404)
    expect(await orders(other)).toEqual([])
    expect(await orders(request)).toEqual([order])
    expect((await stock(request)).lamp).toBe(4)

    // Still 404, not 409, once the order can no longer be cancelled.
    await other.post(`/api/orders/${order.id}/pack`)
    await refused(await other.post(`/api/orders/${order.id}/cancel`), 404)
    await other.dispose()
  })

  test('answers 404 for an order that does not exist', async ({ request }) => {
    await refused(await request.get('/api/orders/999999'), 404)
    await refused(await request.post('/api/orders/999999/cancel'), 404)
    await refused(await request.post('/api/orders/999999/pack'), 404)
  })
})

test.describe('page', () => {
  test('places an order with a coupon and shows the confirmation', async ({ page }) => {
    await fillOrder(page, { 'Desk lamp': 1, 'Warm bulb': 2 }, 'WELCOME10')
    await press(page)

    await expect(region(page).getByRole('heading')).toHaveText(/^Order \d+ received$/)
    const [order] = await orders(page.request)
    expect(order.items).toEqual([item('lamp', 1), item('bulb', 2)])
    await expect(region(page).getByRole('heading')).toHaveText(`Order ${order.id} received`)
    await expect(region(page).getByText('Total 50.00', { exact: true })).toBeVisible()
    await expect(region(page).getByRole('button', { name: 'Cancel order' })).toBeVisible()
    expect(await stock(page.request)).toEqual({ lamp: 4, shade: 8, bulb: 48 })
  })

  test('cancels the order and restocks it', async ({ page }) => {
    await fillOrder(page, { 'Glass shade': 2 })
    await press(page)
    await region(page).getByRole('button', { name: 'Cancel order' }).click()

    await expect(region(page).getByRole('heading')).toHaveText(/^Order \d+ cancelled$/)
    expect((await orders(page.request))[0].status).toBe('cancelled')
    expect(await stock(page.request)).toEqual(full)
  })

  test('makes one order when the button is double-clicked', async ({ page }) => {
    let release
    const held = new Promise((resolve) => { release = resolve })
    let posts = 0
    page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/orders')) posts++ })
    await page.route('**/api/orders', async (route) => { await held; await route.continue() })

    await fillOrder(page, { 'Desk lamp': 1 })
    await page.getByRole('button', { name: 'Place order' }).dblclick()
    release()

    await expect(region(page).getByRole('heading')).toHaveText(/received$/)
    await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled()
    expect(posts).toBe(1)
    expect(await orders(page.request)).toHaveLength(1)
    expect((await stock(page.request)).lamp).toBe(4)
  })

  const refusals = [
    { name: 'not enough stock', quantities: { 'Desk lamp': 6 }, reason: /5.*Desk lamp/ },
    { name: 'quantity over 10', quantities: { 'Warm bulb': 11 }, reason: /1 to 10/ },
    { name: 'nothing chosen', quantities: {}, reason: /at least one/i },
    { name: 'unknown coupon', quantities: { 'Desk lamp': 1 }, coupon: 'NOPE', reason: /coupon/i },
  ]
  for (const { name, quantities, coupon, reason } of refusals) {
    test(`says why an order is refused: ${name}`, async ({ page }) => {
      await fillOrder(page, quantities, coupon)
      await press(page)
      await expect(page.getByRole('alert')).toHaveText(reason)
      await expect(region(page)).toBeHidden()
      expect(await orders(page.request)).toEqual([])
    })
  }

  test('says why a cancellation is refused', async ({ page, request }) => {
    await fillOrder(page, { 'Desk lamp': 1 })
    await press(page)
    await expect(region(page).getByRole('heading')).toHaveText(/received$/)
    const [order] = await orders(page.request)
    expect((await request.post(`/api/orders/${order.id}/pack`)).status()).toBe(200)

    await region(page).getByRole('button', { name: 'Cancel order' }).click()
    await expect(page.getByRole('alert')).toHaveText(/no longer be cancelled/i)
    expect((await orders(page.request))[0].status).toBe('packed')
  })
})

const days = [
  { now: '2026-03-05T20:59:00.000Z', timezoneId: 'Asia/Tokyo', day: '5 March' },
  { now: '2026-03-05T21:00:00.000Z', timezoneId: 'Europe/London', day: '6 March' },
  { now: '2026-03-05T22:30:00.000Z', timezoneId: 'America/Los_Angeles', day: '6 March' },
]
for (const { now, timezoneId, day } of days) {
  test.describe(`order placed at ${now}, customer in ${timezoneId}`, () => {
    test.use({ now, timezoneId })

    test(`shows ${day}, the day in Istanbul`, async ({ page }) => {
      await fillOrder(page, { 'Warm bulb': 1 })
      await press(page)
      await expect(region(page).getByText(`Placed on ${day}`, { exact: true })).toBeVisible()
      expect((await orders(page.request))[0].placedAt).toBe(now)
    })
  })
}
```