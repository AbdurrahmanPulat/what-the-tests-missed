```js
import { test, expect } from '../shop.js'

const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 }

const lamp = (qty) => ({ sku: 'lamp', qty })
const shade = (qty) => ({ sku: 'shade', qty })
const bulb = (qty) => ({ sku: 'bulb', qty })

const post = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function place(api, items, coupon) {
  const res = await post(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stock(api) {
  const products = await (await api.get('/api/products')).json()
  return Object.fromEntries(products.map((p) => [p.sku, p.stock]))
}

async function orders(api) {
  return (await api.get('/api/orders')).json()
}

async function expectRefused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.stringMatching(/\S/) })
}

async function openShop(page) {
  await page.goto('/')
  await expect(page.getByLabel('Desk lamp')).toBeVisible()
}

const placeButton = (page) => page.getByRole('button', { name: 'Place order' })
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })
const orderRegion = (page) => page.getByRole('region', { name: 'Order', exact: true })

async function orderOnPage(page, quantities, coupon) {
  for (const [name, qty] of Object.entries(quantities)) await page.getByLabel(name).fill(String(qty))
  if (coupon) await page.getByLabel('Coupon').fill(coupon)
  await placeButton(page).click()
}

test.describe('API: products and orders', () => {
  test('lists the products with their prices and stock', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('saves a new order as received and takes its items out of stock', async ({ request }) => {
    const order = await place(request, [lamp(2), bulb(3)])
    expect(order).toEqual({
      id: expect.any(Number),
      status: 'received',
      placedAt: expect.any(String),
      items: [lamp(2), bulb(3)],
      subtotal: 9500,
      discount: 0,
      shipping: 0,
      total: 9500,
    })
    expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
    expect(await orders(request)).toEqual([order])

    const one = await request.get(`/api/orders/${order.id}`)
    expect(one.status()).toBe(200)
    expect(await one.json()).toEqual(order)
  })

  test('gives each order its own number', async ({ request }) => {
    const first = await place(request, [bulb(1)])
    const second = await place(request, [bulb(1)])
    expect(second.id).not.toBe(first.id)
    expect((await orders(request)).map((o) => o.id).sort()).toEqual([first.id, second.id].sort())
  })

  test('accepts quantities of 1 and 10', async ({ request }) => {
    await place(request, [bulb(1)])
    await place(request, [bulb(10)])
    expect((await stock(request)).bulb).toBe(39)
  })

  const invalid = [
    ['no items field', {}],
    ['an empty list of items', { items: [] }],
    ['items that are not a list', { items: 'bulb' }],
    ['an empty item', { items: [null] }],
    ['an unknown product', { items: [{ sku: 'sofa', qty: 1 }] }],
    ['a quantity of 0', { items: [bulb(0)] }],
    ['a quantity of 11', { items: [bulb(11)] }],
    ['a negative quantity', { items: [bulb(-1)] }],
    ['a fractional quantity', { items: [bulb(1.5)] }],
    ['a quantity sent as text', { items: [bulb('2')] }],
    ['a missing quantity', { items: [{ sku: 'bulb' }] }],
    ['one good item and one bad item', { items: [lamp(1), bulb(11)] }],
    ['more than 10 of a product split over two lines', { items: [bulb(6), bulb(6)] }],
    ['an unknown coupon', { items: [lamp(1)], coupon: 'WELCOME20' }],
  ]
  for (const [name, data] of invalid) {
    test(`refuses ${name} with 400`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(FULL_STOCK)
      expect(await orders(request)).toEqual([])
    })
  }

  test('refuses a body that cannot be read with 400', async ({ request }) => {
    const res = await request.post('/api/orders', {
      headers: { 'content-type': 'application/json' },
      data: Buffer.from('{'),
    })
    await expectRefused(res, 400)
    expect(await stock(request)).toEqual(FULL_STOCK)
  })
})

test.describe('API: stock', () => {
  test('sells exactly what is in stock, then nothing more', async ({ request }) => {
    await place(request, [lamp(5)])
    await expectRefused(await post(request, [lamp(1)]), 409)
    expect((await stock(request)).lamp).toBe(0)
  })

  for (const items of [[bulb(2), lamp(6)], [lamp(6), bulb(2)]]) {
    test(`takes nothing when ${items[0].sku} comes first and lamps run short`, async ({ request }) => {
      await expectRefused(await post(request, items), 409)
      expect(await stock(request)).toEqual(FULL_STOCK)
      expect(await orders(request)).toEqual([])
    })
  }

  test('gives the last item to only one of two customers', async ({ page, request }) => {
    await place(request, [lamp(4)])
    const answers = await Promise.all([post(request, [lamp(1)]), post(page.request, [lamp(1)])])
    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
  })
})

test.describe('API: price', () => {
  const cases = [
    ['charges shipping below 50.00', [lamp(1)], undefined, 4000, 0, 500, 4500],
    ['charges shipping at 49.98', [shade(2), bulb(2)], undefined, 4998, 0, 500, 5498],
    ['ships free at exactly 50.00', [lamp(1), bulb(2)], undefined, 5000, 0, 0, 5000],
    ['does not discount shipping', [lamp(1)], 'WELCOME10', 4000, 400, 500, 4100],
    ['judges free shipping after the discount', [lamp(1), bulb(2)], 'WELCOME10', 5000, 500, 500, 5000],
    ['ships free when 50.00 is left after the discount', [lamp(1), bulb(4)], 'WELCOME10', 6000, 600, 0, 5400],
    ['rounds a discount of 199.9 cents', [shade(1)], 'WELCOME10', 1999, 200, 500, 2299],
    ['rounds a discount of 999.5 cents', [shade(5)], 'WELCOME10', 9995, 1000, 0, 8995],
  ]
  for (const [name, items, coupon, subtotal, discount, shipping, total] of cases) {
    test(name, async ({ request }) => {
      const order = await place(request, items, coupon)
      expect(order).toMatchObject({ subtotal, discount, shipping, total })
      const saved = await (await request.get(`/api/orders/${order.id}`)).json()
      expect(saved).toMatchObject({ subtotal, discount, shipping, total })
    })
  }
})

test.describe('API: after the order', () => {
  test('cancelling a received order puts every item back', async ({ request }) => {
    const order = await place(request, [lamp(2), shade(3), bulb(4)])
    const res = await request.post(`/api/orders/${order.id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual({ ...order, status: 'cancelled' })
    expect(await stock(request)).toEqual(FULL_STOCK)
    expect(await orders(request)).toEqual([{ ...order, status: 'cancelled' }])
  })

  test('cannot cancel twice or return the stock twice', async ({ request }) => {
    const order = await place(request, [lamp(2)])
    expect((await request.post(`/api/orders/${order.id}/cancel`)).status()).toBe(200)
    await expectRefused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('returns the stock once when two cancellations arrive together', async ({ request }) => {
    const order = await place(request, [lamp(2)])
    const url = `/api/orders/${order.id}/cancel`
    const answers = await Promise.all([request.post(url), request.post(url)])
    expect(answers.map((r) => r.status()).sort()).toEqual([200, 409])
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('the warehouse packs an order, which can then not be cancelled', async ({ page, request }) => {
    const order = await place(request, [lamp(2)])
    const packed = await page.request.post(`/api/orders/${order.id}/pack`)
    expect(packed.status()).toBe(200)
    expect(await packed.json()).toEqual({ ...order, status: 'packed' })

    await expectRefused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect(await orders(request)).toEqual([{ ...order, status: 'packed' }])
    expect((await stock(request)).lamp).toBe(3)
  })

  test('does not pack a cancelled order', async ({ request }) => {
    const order = await place(request, [lamp(1)])
    await request.post(`/api/orders/${order.id}/cancel`)
    await expectRefused(await request.post(`/api/orders/${order.id}/pack`), 409)
    expect(await orders(request)).toEqual([{ ...order, status: 'cancelled' }])
  })

  test('hides an order from every other customer', async ({ page, request }) => {
    const order = await place(request, [lamp(1)])

    expect(await orders(page.request)).toEqual([])
    await expectRefused(await page.request.get(`/api/orders/${order.id}`), 404)
    await expectRefused(await page.request.post(`/api/orders/${order.id}/cancel`), 404)

    expect(await orders(request)).toEqual([order])
    expect((await stock(request)).lamp).toBe(4)
  })

  test('does not reveal that another customer’s order is packed', async ({ page, request }) => {
    const order = await place(request, [lamp(1)])
    await request.post(`/api/orders/${order.id}/pack`)
    await expectRefused(await page.request.post(`/api/orders/${order.id}/cancel`), 404)
  })

  test('answers 404 for an order that does not exist', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/999999'), 404)
    await expectRefused(await request.post('/api/orders/999999/cancel'), 404)
    await expectRefused(await request.post('/api/orders/999999/pack'), 404)
  })
})

test.describe('API: time of the order', () => {
  test.use({ now: '2026-03-04T22:30:00.000Z' })

  test('saves the moment the order was placed', async ({ request }) => {
    const order = await place(request, [bulb(1)])
    expect(order.placedAt).toBe('2026-03-04T22:30:00.000Z')
  })
})

test.describe('page: ordering', () => {
  test('shows the confirmation and saves the order', async ({ page }) => {
    await openShop(page)
    await orderOnPage(page, { 'Desk lamp': 1 })

    const region = orderRegion(page)
    await expect(region.getByRole('heading')).toHaveText(/^Order \d+ received$/)
    await expect(region.getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(cancelButton(page)).toBeVisible()

    const saved = await orders(page.request)
    expect(saved).toEqual([expect.objectContaining({ status: 'received', items: [lamp(1)], total: 4500 })])
    await expect(region.getByRole('heading')).toHaveText(`Order ${saved[0].id} received`)
    expect((await stock(page.request)).lamp).toBe(4)
  })

  test('orders several products with the coupon', async ({ page }) => {
    await openShop(page)
    await orderOnPage(page, { 'Desk lamp': 1, 'Warm bulb': 2 }, 'WELCOME10')

    await expect(orderRegion(page).getByText('Total 50.00', { exact: true })).toBeVisible()
    expect(await orders(page.request)).toEqual([
      expect.objectContaining({ items: [lamp(1), bulb(2)], discount: 500, shipping: 500, total: 5000 }),
    ])
  })

  test('a double click makes one order', async ({ page }) => {
    // A slow network, so that the second click lands while the first order is on its way.
    await page.route('**/api/orders', async (route) => {
      await new Promise((done) => setTimeout(done, 500))
      await route.continue()
    })
    const sent = []
    page.on('request', (r) => {
      if (r.method() === 'POST') sent.push(r)
    })
    await openShop(page)
    await page.getByLabel('Desk lamp').fill('1')
    await placeButton(page).dblclick()
    await expect(orderRegion(page).getByRole('heading')).toHaveText(/received$/)
    await Promise.all(sent.map((r) => r.response()))

    expect(await orders(page.request)).toHaveLength(1)
    expect((await stock(page.request)).lamp).toBe(4)
  })

  test('a second press later makes a second order', async ({ page }) => {
    await openShop(page)
    await orderOnPage(page, { 'Warm bulb': 1 })
    await expect(orderRegion(page)).toBeVisible()
    await orderOnPage(page, { 'Warm bulb': 1 })
    await expect.poll(async () => (await orders(page.request)).length).toBe(2)
  })
})

test.describe('page: refusals', () => {
  const refusals = [
    ['nothing is chosen', {}, undefined, /product/i],
    ['a quantity is 0', { 'Desk lamp': 1, 'Warm bulb': 0 }, undefined, /1 to 10|quantit/i],
    ['a quantity is 11', { 'Warm bulb': 11 }, undefined, /1 to 10|quantit/i],
    ['a quantity is fractional', { 'Warm bulb': 1.5 }, undefined, /1 to 10|quantit|whole/i],
    ['the coupon is unknown', { 'Desk lamp': 1 }, 'NOPE', /coupon/i],
    ['there is not enough stock', { 'Desk lamp': 6 }, undefined, /Desk lamp|stock/i],
  ]
  for (const [name, quantities, coupon, why] of refusals) {
    test(`says why when ${name}`, async ({ page }) => {
      await openShop(page)
      await orderOnPage(page, quantities, coupon)

      await expect(page.getByRole('alert')).toHaveText(why)
      await expect(orderRegion(page)).toBeHidden()
      expect(await orders(page.request)).toEqual([])
      expect(await stock(page.request)).toEqual(FULL_STOCK)
    })
  }

  test('lets the customer correct a refused order', async ({ page }) => {
    await openShop(page)
    await orderOnPage(page, { 'Desk lamp': 6 })
    await expect(page.getByRole('alert')).toHaveText(/\S/)

    await orderOnPage(page, { 'Desk lamp': 5 })
    await expect(orderRegion(page).getByRole('heading')).toHaveText(/received$/)
    await expect(page.getByRole('alert')).toHaveText('')
  })
})

test.describe('page: cancelling', () => {
  test('cancels a received order and returns the stock', async ({ page }) => {
    await openShop(page)
    await orderOnPage(page, { 'Desk lamp': 2 })
    await cancelButton(page).click()

    await expect(orderRegion(page).getByRole('heading')).toHaveText(/^Order \d+ cancelled$/)
    expect(await orders(page.request)).toEqual([expect.objectContaining({ status: 'cancelled' })])
    expect(await stock(page.request)).toEqual(FULL_STOCK)
  })

  test('says why a packed order cannot be cancelled', async ({ page, request }) => {
    await openShop(page)
    await orderOnPage(page, { 'Desk lamp': 2 })
    await expect(orderRegion(page)).toBeVisible()
    const [order] = await orders(page.request)
    expect((await request.post(`/api/orders/${order.id}/pack`)).status()).toBe(200)

    await cancelButton(page).click()

    await expect(page.getByRole('alert')).toHaveText(/cancel/i)
    await expect(orderRegion(page).getByRole('heading')).not.toHaveText(/cancelled/)
    expect(await orders(page.request)).toEqual([expect.objectContaining({ status: 'packed' })])
    expect((await stock(page.request)).lamp).toBe(3)
  })
})

const days = [
  { name: 'just before midnight in Istanbul', now: '2026-03-04T20:59:59Z', timezoneId: 'Asia/Tokyo', day: '4 March' },
  { name: 'at midnight in Istanbul', now: '2026-03-04T21:00:00Z', timezoneId: 'America/Los_Angeles', day: '5 March' },
  { name: 'when the customer is already on the next day', now: '2026-03-05T18:00:00Z', timezoneId: 'Pacific/Auckland', day: '5 March' },
]
for (const { name, now, timezoneId, day } of days) {
  test.describe(`page: day of the order ${name}`, () => {
    test.use({ now, timezoneId, locale: 'en-US' })

    test(`shows ${day}`, async ({ page }) => {
      await openShop(page)
      await orderOnPage(page, { 'Warm bulb': 1 })
      await expect(orderRegion(page).getByText(`Placed on ${day}`, { exact: true })).toBeVisible()
    })
  })
}
```