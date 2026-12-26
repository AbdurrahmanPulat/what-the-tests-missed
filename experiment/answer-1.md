```js
import { test as base, expect } from '../shop.js'

// `other` is one more customer, separate from both `page` and `request`.
const test = base.extend({
  other: async ({ playwright, baseURL }, use) => {
    const context = await playwright.request.newContext({ baseURL })
    await use(context)
    await context.dispose()
  },
})

const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 }
const refusal = { error: expect.stringMatching(/\S/) }

const line = (sku, qty) => ({ sku, qty })
const post = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function place(api, items, coupon) {
  const res = await post(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stock(api) {
  const res = await api.get('/api/products')
  return Object.fromEntries((await res.json()).map((p) => [p.sku, p.stock]))
}

async function orders(api) {
  const res = await api.get('/api/orders')
  expect(res.status()).toBe(200)
  return res.json()
}

async function saved(api, id) {
  const res = await api.get(`/api/orders/${id}`)
  expect(res.status()).toBe(200)
  return res.json()
}

async function expectRefused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual(refusal)
}

const field = (page, name) => page.getByLabel(name, { exact: true })
const placeButton = (page) => page.getByRole('button', { name: 'Place order' })
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })
const orderRegion = (page) => page.getByRole('region', { name: 'Order', exact: true })

async function orderOnPage(page, quantities, coupon) {
  await page.goto('/')
  for (const [name, qty] of Object.entries(quantities)) await field(page, name).fill(String(qty))
  if (coupon) await field(page, 'Coupon').fill(coupon)
  await placeButton(page).click()
}

test.describe('products', () => {
  test('the API lists the products with prices in cents and stock', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('the page has a number field per product, a coupon field and a button', async ({ page }) => {
    await page.goto('/')
    for (const name of ['Desk lamp', 'Glass shade', 'Warm bulb']) {
      await expect(field(page, name)).toHaveAttribute('type', 'number')
    }
    await expect(field(page, 'Coupon')).toBeVisible()
    await expect(placeButton(page)).toBeEnabled()
  })
})

test.describe('placing an order', () => {
  test.describe('with a fixed clock', () => {
    test.use({ now: '2026-03-05T10:00:00Z' })

    test('answers with the order, saves it as received and takes stock', async ({ request }) => {
      const items = [line('lamp', 2), line('bulb', 3)]
      const order = await place(request, items)
      expect(order).toEqual({
        id: expect.any(Number),
        status: 'received',
        placedAt: '2026-03-05T10:00:00.000Z',
        items,
        subtotal: 9500,
        discount: 0,
        shipping: 0,
        total: 9500,
      })
      expect(await saved(request, order.id)).toEqual(order)
      expect(await orders(request)).toEqual([order])
      expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
    })
  })

  for (const qty of [1, 10]) {
    test(`accepts a quantity of ${qty}`, async ({ request }) => {
      await place(request, [line('bulb', qty)])
      expect((await stock(request)).bulb).toBe(50 - qty)
    })
  }

  const invalid = [
    ['no items field', {}],
    ['an empty list of items', { items: [] }],
    ['items that are not a list', { items: 'lamp' }],
    ['an empty item', { items: [null] }],
    ['an unknown product', { items: [line('sofa', 1)] }],
    ['a quantity of 0', { items: [line('bulb', 0)] }],
    ['a negative quantity', { items: [line('bulb', -1)] }],
    ['a quantity of 11', { items: [line('bulb', 11)] }],
    ['a fractional quantity', { items: [line('bulb', 1.5)] }],
    ['a quantity given as text', { items: [line('bulb', '2')] }],
    ['a missing quantity', { items: [{ sku: 'bulb' }] }],
    ['a product split over two lines to pass the limit', { items: [line('bulb', 6), line('bulb', 6)] }],
    ['one good item and one bad item', { items: [line('lamp', 1), line('bulb', 11)] }],
    ['an unknown coupon', { items: [line('lamp', 1)], coupon: 'WELCOME20' }],
  ]
  for (const [what, data] of invalid) {
    test(`refuses ${what} with 400 and takes nothing`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(FULL_STOCK)
      expect(await orders(request)).toEqual([])
    })
  }

  test('refuses a body that cannot be read with 400', async ({ request }) => {
    const res = await request.post('/api/orders', {
      headers: { 'content-type': 'application/json' },
      data: Buffer.from('{not json'),
    })
    await expectRefused(res, 400)
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('refuses more than the stock with 409 and takes nothing from any item', async ({ request }) => {
    await expectRefused(await post(request, [line('bulb', 2), line('lamp', 6)]), 409)
    expect(await stock(request)).toEqual(FULL_STOCK)
    expect(await orders(request)).toEqual([])
  })

  test('sells the whole stock and then no more', async ({ request }) => {
    await place(request, [line('lamp', 5)])
    await expectRefused(await post(request, [line('lamp', 1)]), 409)
    expect((await stock(request)).lamp).toBe(0)
  })

  test('gives the last item to only one of two simultaneous customers', async ({ request, other }) => {
    await place(request, [line('lamp', 4)])
    await stock(other) // makes `other` a customer and opens its connection before the race

    const answers = await Promise.all([post(request, [line('lamp', 1)]), post(other, [line('lamp', 1)])])

    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
  })
})

test.describe('price', () => {
  const cases = [
    // what, items, coupon, subtotal, discount, shipping, total
    ['charges shipping under 50.00', [line('lamp', 1)], undefined, 4000, 0, 500, 4500],
    ['charges shipping just under 50.00', [line('shade', 2), line('bulb', 2)], undefined, 4998, 0, 500, 5498],
    ['ships free at exactly 50.00', [line('lamp', 1), line('bulb', 2)], undefined, 5000, 0, 0, 5000],
    ['ships free over 50.00', [line('lamp', 2)], undefined, 8000, 0, 0, 8000],
    ['discounts the items but not shipping', [line('lamp', 1)], 'WELCOME10', 4000, 400, 500, 4100],
    ['judges free shipping after the discount', [line('lamp', 1), line('bulb', 2)], 'WELCOME10', 5000, 500, 500, 5000],
    ['ships free when the discounted items reach over 50.00', [line('lamp', 1), line('bulb', 4)], 'WELCOME10', 6000, 600, 0, 5400],
    ['rounds the discount up to the nearest cent', [line('shade', 1)], 'WELCOME10', 1999, 200, 500, 2299],
    ['rounds the discount down to the nearest cent', [line('shade', 6)], 'WELCOME10', 11994, 1199, 0, 10795],
  ]
  for (const [what, items, coupon, subtotal, discount, shipping, total] of cases) {
    test(what, async ({ request }) => {
      const order = await place(request, items, coupon)
      expect(order).toMatchObject({ subtotal, discount, shipping, total })
      expect(await saved(request, order.id)).toMatchObject({ subtotal, discount, shipping, total })
    })
  }
})

test.describe('after the order', () => {
  test('the warehouse can pack any customer’s order', async ({ request, other }) => {
    const order = await place(request, [line('lamp', 1)])
    const res = await other.post(`/api/orders/${order.id}/pack`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual({ ...order, status: 'packed' })
    expect(await saved(request, order.id)).toEqual({ ...order, status: 'packed' })
  })

  test('cancelling a received order puts every item back', async ({ request }) => {
    const order = await place(request, [line('lamp', 2), line('shade', 3)])
    const res = await request.post(`/api/orders/${order.id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual({ ...order, status: 'cancelled' })
    expect(await saved(request, order.id)).toEqual({ ...order, status: 'cancelled' })
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('an order cannot be cancelled twice', async ({ request }) => {
    await place(request, [line('lamp', 1)])
    const order = await place(request, [line('lamp', 2)])
    expect((await request.post(`/api/orders/${order.id}/cancel`)).status()).toBe(200)

    await expectRefused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect((await stock(request)).lamp).toBe(4)
  })

  test('a packed order cannot be cancelled', async ({ request }) => {
    const order = await place(request, [line('lamp', 2)])
    expect((await request.post(`/api/orders/${order.id}/pack`)).status()).toBe(200)

    await expectRefused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect((await saved(request, order.id)).status).toBe('packed')
    expect((await stock(request)).lamp).toBe(3)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const order = await place(request, [line('lamp', 1)])
    expect((await request.post(`/api/orders/${order.id}/cancel`)).status()).toBe(200)

    await expectRefused(await request.post(`/api/orders/${order.id}/pack`), 409)
    expect((await saved(request, order.id)).status).toBe('cancelled')
  })

  test('customers cannot see or cancel each other’s orders', async ({ request, other }) => {
    const mine = await place(request, [line('lamp', 1)])
    const theirs = await place(other, [line('bulb', 1)])

    expect(await orders(request)).toEqual([mine])
    expect(await orders(other)).toEqual([theirs])
    await expectRefused(await other.get(`/api/orders/${mine.id}`), 404)
    await expectRefused(await other.post(`/api/orders/${mine.id}/cancel`), 404)
    expect(await saved(request, mine.id)).toEqual(mine)
    expect((await stock(request)).lamp).toBe(4)
  })

  test('an order that does not exist is 404', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/999999'), 404)
    await expectRefused(await request.post('/api/orders/999999/cancel'), 404)
    await expectRefused(await request.post('/api/orders/999999/pack'), 404)
  })
})

test.describe('the page', () => {
  test('shows the confirmation and saves the order', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1 })

    const region = orderRegion(page)
    await expect(region.getByRole('heading', { name: /^Order \d+ received$/ })).toBeVisible()
    await expect(region.getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(cancelButton(page)).toBeVisible()

    const [order] = await orders(page.request)
    expect(order).toMatchObject({ status: 'received', items: [line('lamp', 1)], total: 4500 })
    await expect(region.getByRole('heading')).toHaveText(`Order ${order.id} received`)
  })

  test('sends every chosen item and the coupon', async ({ page }) => {
    await orderOnPage(page, { 'Glass shade': 1, 'Warm bulb': 2 }, 'WELCOME10')

    // items 29.99, discount 3.00, shipping 5.00
    await expect(orderRegion(page).getByText('Total 31.99', { exact: true })).toBeVisible()
    const [order] = await orders(page.request)
    expect(order.items).toEqual([line('shade', 1), line('bulb', 2)])
    expect(await stock(page.request)).toEqual({ lamp: 5, shade: 7, bulb: 48 })
  })

  test('makes only one order when the button is double-clicked', async ({ page }) => {
    const sent = []
    // Hold each order back, so the second click always lands while the first is still in progress.
    await page.route('**/api/orders', async (route) => {
      if (route.request().method() === 'POST') await new Promise((done) => setTimeout(done, 500))
      await route.continue()
    })
    page.on('request', (r) => { if (r.method() === 'POST') sent.push(r) })

    await page.goto('/')
    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).dblclick()
    await expect(orderRegion(page)).toBeVisible()
    await Promise.all(sent.map((r) => r.response()))

    expect(await orders(page.request)).toHaveLength(1)
    expect((await stock(page.request)).lamp).toBe(4)
  })

  test('cancels an order and returns the stock', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 2 })
    await cancelButton(page).click()

    await expect(orderRegion(page).getByRole('heading', { name: /^Order \d+ cancelled$/ })).toBeVisible()
    expect((await orders(page.request))[0].status).toBe('cancelled')
    expect(await stock(page.request)).toEqual(FULL_STOCK)
  })

  test('says why a packed order cannot be cancelled', async ({ page, request }) => {
    await orderOnPage(page, { 'Desk lamp': 1 })
    await expect(orderRegion(page)).toBeVisible()
    const [order] = await orders(page.request)
    expect((await request.post(`/api/orders/${order.id}/pack`)).status()).toBe(200)

    await cancelButton(page).click()

    await expect(page.getByRole('alert')).toHaveText(/cancel/i)
    expect((await saved(page.request, order.id)).status).toBe('packed')
    expect((await stock(page.request)).lamp).toBe(4)
  })

  const refused = [
    ['there is not enough stock', { 'Desk lamp': 6 }, undefined, /Desk lamp/i],
    ['the quantity is too high', { 'Warm bulb': 11 }, undefined, /quantit|10/i],
    ['the quantity is zero', { 'Warm bulb': 0 }, undefined, /quantit|10/i],
    ['the coupon is unknown', { 'Desk lamp': 1 }, 'NOPE', /coupon/i],
    ['nothing is chosen', {}, undefined, /product|item/i],
  ]
  for (const [why, quantities, coupon, message] of refused) {
    test(`says why when ${why}`, async ({ page }) => {
      await page.goto('/')
      await expect(field(page, 'Desk lamp')).toBeVisible()
      for (const [name, qty] of Object.entries(quantities)) await field(page, name).fill(String(qty))
      if (coupon) await field(page, 'Coupon').fill(coupon)
      await placeButton(page).click()

      await expect(page.getByRole('alert')).toHaveText(message)
      await expect(orderRegion(page)).toBeHidden()
      expect(await orders(page.request)).toEqual([])
      expect(await stock(page.request)).toEqual(FULL_STOCK)
    })
  }
})

test.describe('the order day for a customer west of Istanbul', () => {
  // 01:30 on 5 March in Istanbul, still 4 March in UTC and in Los Angeles
  test.use({ now: '2026-03-04T22:30:00Z', timezoneId: 'America/Los_Angeles' })

  test('is the day in Istanbul', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1 })
    await expect(orderRegion(page).getByText('Placed on 5 March', { exact: true })).toBeVisible()
  })
})

test.describe('the order day for a customer east of Istanbul', () => {
  // 23:30 on 5 March in Istanbul, already 6 March in Tokyo
  test.use({ now: '2026-03-05T20:30:00Z', timezoneId: 'Asia/Tokyo' })

  test('is the day in Istanbul', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1 })
    await expect(orderRegion(page).getByText('Placed on 5 March', { exact: true })).toBeVisible()
  })
})
```