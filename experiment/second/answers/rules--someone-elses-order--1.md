```js
import { test, expect } from '../shop.js'

const lamp = (qty = 1) => ({ sku: 'lamp', qty })
const shade = (qty = 1) => ({ sku: 'shade', qty })
const bulb = (qty = 1) => ({ sku: 'bulb', qty })
const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 }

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

const orders = async (api) => (await api.get('/api/orders')).json()
const saved = async (api, id) => (await api.get(`/api/orders/${id}`)).json()

async function expectRefused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.any(String) })
}

async function buy(page, quantities, coupon) {
  await page.goto('/')
  for (const [name, qty] of Object.entries(quantities)) {
    await page.getByLabel(name).fill(String(qty))
  }
  if (coupon) await page.getByLabel('Coupon').fill(coupon)
  await page.getByRole('button', { name: 'Place order' }).click()
}

const confirmation = (page) => page.getByRole('region', { name: 'Order', exact: true })

test.describe('API: products and customers', () => {
  test('lists the products with price in cents and stock', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('sets the customer cookie once and then keeps it', async ({ request }) => {
    const first = await request.get('/api/products')
    expect(first.headers()['set-cookie']).toContain('customer=')
    const second = await request.get('/api/products')
    expect(second.headers()['set-cookie']).toBeUndefined()
  })
})

test.describe('API: placing an order', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })

  test('answers with the order, saves it and takes the stock', async ({ request }) => {
    const order = await place(request, [lamp(2), bulb(3)])
    expect(order).toEqual({
      id: expect.any(Number),
      status: 'received',
      placedAt: '2026-03-05T10:00:00.000Z',
      items: [lamp(2), bulb(3)],
      subtotal: 9500,
      discount: 0,
      shipping: 0,
      total: 9500,
    })
    expect(await saved(request, order.id)).toEqual(order)
    expect(await orders(request)).toEqual([order])
    expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
  })

  test('gives each order its own number', async ({ request }) => {
    const first = await place(request, [bulb()])
    const second = await place(request, [bulb()])
    expect(second.id).not.toBe(first.id)
    expect(await orders(request)).toHaveLength(2)
  })

  test('accepts a quantity of 10', async ({ request }) => {
    await place(request, [bulb(10)])
    expect((await stock(request)).bulb).toBe(40)
  })

  test('accepts an order for everything in stock', async ({ request }) => {
    await place(request, [lamp(5)])
    expect((await stock(request)).lamp).toBe(0)
  })

  const invalid = {
    'no items field': {},
    'an empty item list': { items: [] },
    'items that are not a list': { items: 'lamp' },
    'an empty item': { items: [null] },
    'an unknown product': { items: [{ sku: 'sofa', qty: 1 }] },
    'no quantity': { items: [{ sku: 'bulb' }] },
    'quantity 0': { items: [bulb(0)] },
    'quantity -1': { items: [bulb(-1)] },
    'quantity 11': { items: [bulb(11)] },
    'quantity 1.5': { items: [bulb(1.5)] },
    'quantity as text': { items: [bulb('1')] },
    'one good and one bad item': { items: [lamp(1), bulb(11)] },
    'an unknown coupon': { items: [lamp(1)], coupon: 'FREE100' },
  }
  for (const [name, data] of Object.entries(invalid)) {
    test(`refuses ${name} with 400`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(FULL_STOCK)
      expect(await orders(request)).toEqual([])
    })
  }

  test('refuses a body that is not JSON with 400', async ({ request }) => {
    const res = await request.post('/api/orders', { data: Buffer.from('not json') })
    await expectRefused(res, 400)
    expect(await orders(request)).toEqual([])
  })

  test('refuses more than the stock and takes nothing, not even the other items', async ({ request }) => {
    await expectRefused(await post(request, [lamp(1), shade(9)]), 409)
    expect(await stock(request)).toEqual(FULL_STOCK)
    expect(await orders(request)).toEqual([])
  })

  test('sells the last item to only one of two simultaneous customers', async ({ request, page }) => {
    await place(request, [lamp(4)])
    const answers = await Promise.all([post(request, [lamp()]), post(page.request, [lamp()])])
    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
  })
})

test.describe('API: price', () => {
  const cases = [
    { name: 'adds shipping to a small order', items: [lamp()], amounts: [4000, 0, 500, 4500] },
    { name: 'charges shipping just below 50.00', items: [shade(2), bulb(2)], amounts: [4998, 0, 500, 5498] },
    { name: 'ships free at exactly 50.00', items: [lamp(), bulb(2)], amounts: [5000, 0, 0, 5000] },
    { name: 'decides free shipping after the discount', items: [lamp(), bulb(2)], coupon: 'WELCOME10', amounts: [5000, 500, 500, 5000] },
    { name: 'ships free when still over 50.00 after the discount', items: [lamp(), shade()], coupon: 'WELCOME10', amounts: [5999, 600, 0, 5399] },
    { name: 'rounds the discount and leaves shipping undiscounted', items: [shade()], coupon: 'WELCOME10', amounts: [1999, 200, 500, 2299] },
  ]
  for (const { name, items, coupon, amounts } of cases) {
    test(name, async ({ request }) => {
      const [subtotal, discount, shipping, total] = amounts
      expect(await place(request, items, coupon)).toMatchObject({ subtotal, discount, shipping, total })
    })
  }
})

test.describe('API: after the order', () => {
  test('packs any customer’s order, and it can then not be cancelled', async ({ request, page }) => {
    const order = await place(request, [lamp(2)])
    const packed = await page.request.post(`/api/orders/${order.id}/pack`)
    expect(packed.status()).toBe(200)
    expect(await packed.json()).toEqual({ ...order, status: 'packed' })

    await expectRefused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect((await saved(request, order.id)).status).toBe('packed')
    expect((await stock(request)).lamp).toBe(3)
  })

  test('cancels a received order and puts the items back', async ({ request }) => {
    const order = await place(request, [lamp(2), bulb(3)])
    const res = await request.post(`/api/orders/${order.id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual({ ...order, status: 'cancelled' })
    expect((await saved(request, order.id)).status).toBe('cancelled')
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('does not cancel twice or return the stock twice', async ({ request }) => {
    await place(request, [lamp()])
    const order = await place(request, [lamp(2)])
    await request.post(`/api/orders/${order.id}/cancel`)
    await expectRefused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect((await stock(request)).lamp).toBe(4)
  })

  test('does not pack a cancelled order', async ({ request }) => {
    const order = await place(request, [lamp()])
    await request.post(`/api/orders/${order.id}/cancel`)
    await expectRefused(await request.post(`/api/orders/${order.id}/pack`), 409)
    expect((await saved(request, order.id)).status).toBe('cancelled')
  })

  test('answers 404 for an order that does not exist', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/999999'), 404)
    await expectRefused(await request.post('/api/orders/999999/cancel'), 404)
    await expectRefused(await request.post('/api/orders/999999/pack'), 404)
  })
})

test.describe('API: other customers', () => {
  test('lists only the customer’s own orders', async ({ request, page }) => {
    const mine = await place(request, [lamp()])
    const theirs = await place(page.request, [bulb()])
    expect(await orders(request)).toEqual([mine])
    expect(await orders(page.request)).toEqual([theirs])
  })

  test('does not show someone else’s order', async ({ request, page }) => {
    const order = await place(request, [lamp()])
    await expectRefused(await page.request.get(`/api/orders/${order.id}`), 404)
  })

  test('does not let someone else cancel an order', async ({ request, page }) => {
    const order = await place(request, [lamp()])
    await expectRefused(await page.request.post(`/api/orders/${order.id}/cancel`), 404)
    expect((await saved(request, order.id)).status).toBe('received')
    expect((await stock(request)).lamp).toBe(4)
  })
})

test.describe('page', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })

  test('places an order and shows the confirmation', async ({ page }) => {
    await buy(page, { 'Desk lamp': 1 })
    const box = confirmation(page)
    await expect(box.getByRole('heading')).toHaveText(/^Order \d+ received$/)
    await expect(box.getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(box.getByText('Placed on 5 March', { exact: true })).toBeVisible()
    await expect(box.getByRole('button', { name: 'Cancel order' })).toBeVisible()

    const [order] = await orders(page.request)
    expect(order).toMatchObject({ status: 'received', items: [lamp()] })
    await expect(box.getByRole('heading')).toHaveText(`Order ${order.id} received`)
  })

  test('sends several products and the coupon', async ({ page }) => {
    await buy(page, { 'Desk lamp': 1, 'Glass shade': 1 }, 'WELCOME10')
    await expect(confirmation(page).getByText('Total 53.99', { exact: true })).toBeVisible()
    expect((await orders(page.request))[0].items).toEqual([lamp(), shade()])
  })

  test('makes one order from a double-click', async ({ page }) => {
    let sent = 0
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/orders') sent++
    })
    await page.goto('/')
    await page.getByLabel('Desk lamp').fill('1')
    const button = page.getByRole('button', { name: 'Place order' })
    await button.dblclick()
    await expect(confirmation(page)).toBeVisible()
    await expect(button).toBeEnabled()

    expect(sent).toBe(1)
    expect(await orders(page.request)).toHaveLength(1)
    expect((await stock(page.request)).lamp).toBe(4)
  })

  test('cancels the order', async ({ page }) => {
    await buy(page, { 'Desk lamp': 2 })
    const box = confirmation(page)
    await box.getByRole('button', { name: 'Cancel order' }).click()
    await expect(box.getByRole('heading')).toHaveText(/^Order \d+ cancelled$/)
    await expect(box.getByRole('button', { name: 'Cancel order' })).toBeHidden()
    expect((await stock(page.request)).lamp).toBe(5)
  })

  test('says why a packed order cannot be cancelled', async ({ page, request }) => {
    await buy(page, { 'Desk lamp': 1 })
    await expect(confirmation(page)).toBeVisible()
    const [order] = await orders(page.request)
    await request.post(`/api/orders/${order.id}/pack`)

    await confirmation(page).getByRole('button', { name: 'Cancel order' }).click()
    await expect(page.getByRole('alert')).toContainText('can no longer be cancelled')
    expect((await saved(page.request, order.id)).status).toBe('packed')
  })

  const refusals = [
    { name: 'there is not enough stock', quantities: { 'Desk lamp': 6 }, why: 'Only 5 of Desk lamp left' },
    { name: 'the quantity is too high', quantities: { 'Warm bulb': 11 }, why: 'from 1 to 10' },
    { name: 'the coupon is unknown', quantities: { 'Desk lamp': 1 }, coupon: 'NOPE', why: 'coupon' },
    { name: 'nothing is chosen', quantities: {}, why: 'at least one product' },
  ]
  for (const { name, quantities, coupon, why } of refusals) {
    test(`says why when ${name}`, async ({ page }) => {
      // With nothing to fill in, wait for the products before pressing the button.
      await page.goto('/')
      await expect(page.getByLabel('Desk lamp')).toBeVisible()
      for (const [label, qty] of Object.entries(quantities)) {
        await page.getByLabel(label).fill(String(qty))
      }
      if (coupon) await page.getByLabel('Coupon').fill(coupon)
      await page.getByRole('button', { name: 'Place order' }).click()

      await expect(page.getByRole('alert')).toContainText(why)
      await expect(confirmation(page)).toBeHidden()
      await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled()
      expect(await orders(page.request)).toEqual([])
    })
  }
})

// The day is Istanbul's, wherever the customer is.
for (const { timezoneId, now, day } of [
  { timezoneId: 'America/Los_Angeles', now: '2026-03-05T22:30:00Z', day: '6 March' },
  { timezoneId: 'Pacific/Auckland', now: '2026-03-05T12:00:00Z', day: '5 March' },
]) {
  test.describe(`page, customer in ${timezoneId}`, () => {
    test.use({ timezoneId, now })

    test(`shows ${day} as the order day`, async ({ page }) => {
      await buy(page, { 'Desk lamp': 1 })
      await expect(confirmation(page).getByText(`Placed on ${day}`, { exact: true })).toBeVisible()
    })
  })
}
```

**For the team**

I couldn't run anything here, so these results come from reading the code.

**Expected failure: customers can read each other's orders.** `does not show someone else’s order` should fail. In `app/server.js`, ownership is only checked for `cancel`, so `GET /api/orders/:id` returns any order to anyone. Order numbers are sequential, which makes them easy to guess. A fix for that line:

```js
const order = orders.get(+one[1]), theirs = one[2] === 'pack' || order?.customer === customer
```

I left the test failing rather than marking it `test.fail()`, because the rule is clear.

**Behavior the tests don't settle:**
- **Packing twice:** packing an already packed order answers 200. Decide whether a repeated warehouse call should succeed or be refused.
- **Double-clicking "Cancel order":** the button isn't disabled while the request runs. A double-click can show "can no longer be cancelled" even though the cancel worked.
- **Same product listed twice:** the server refuses it with 400, but the rules don't mention it.
- **Cookie timing:** the rules say the cookie is set on the first request, but `/` and `/shop.js` don't set it. The first API call does.