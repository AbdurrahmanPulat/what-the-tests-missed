Save this as `tests/e2e/shop.spec.js`, so that `'../shop.js'` resolves to your helper.

```js
import { test, expect } from '../shop.js'

const lamp = (qty = 1) => ({ sku: 'lamp', qty })
const shade = (qty = 1) => ({ sku: 'shade', qty })
const bulb = (qty = 1) => ({ sku: 'bulb', qty })

const post = (request, items, coupon) => request.post('/api/orders', { data: { items, coupon } })

async function place(request, items = [lamp()], coupon) {
  const res = await post(request, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stock(request) {
  const res = await request.get('/api/products')
  return Object.fromEntries((await res.json()).map((p) => [p.sku, p.stock]))
}

const orders = async (request) => (await request.get('/api/orders')).json()
const FULL = { lamp: 5, shade: 8, bulb: 50 }

async function expectRefused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.any(String) })
}

test.describe('API: products and placing orders', () => {
  test('lists the products with prices in cents', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('saves the order as received and takes the items from stock', async ({ request }) => {
    const order = await place(request, [lamp(2), bulb(3)])
    expect(order).toEqual({
      id: expect.any(Number), status: 'received', placedAt: expect.any(String),
      items: [lamp(2), bulb(3)], subtotal: 9500, discount: 0, shipping: 0, total: 9500,
    })
    const saved = await request.get(`/api/orders/${order.id}`)
    expect(saved.status()).toBe(200)
    expect(await saved.json()).toEqual(order)
    expect(await orders(request)).toEqual([order])
    expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
  })

  test('accepts a quantity of 10', async ({ request }) => {
    await place(request, [bulb(10)])
    expect((await stock(request)).bulb).toBe(40)
  })

  const invalid = {
    'no items field': {},
    'an empty list': { items: [] },
    'items that are not a list': { items: 'lamp' },
    'a null item': { items: [null] },
    'an unknown product': { items: [{ sku: 'sofa', qty: 1 }] },
    'a missing quantity': { items: [{ sku: 'lamp' }] },
    'quantity 0': { items: [lamp(0)] },
    'a negative quantity': { items: [lamp(-1)] },
    'quantity 11': { items: [bulb(11)] },
    'a fractional quantity': { items: [lamp(1.5)] },
    'a quantity as text': { items: [lamp('2')] },
    'one good and one bad item': { items: [lamp(), bulb(0)] },
    'an unknown coupon': { items: [lamp()], coupon: 'FREE' },
  }
  for (const [name, data] of Object.entries(invalid)) {
    test(`refuses ${name} with 400`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(FULL)
      expect(await orders(request)).toEqual([])
    })
  }

  test('refuses a body that is not JSON with 400', async ({ request }) => {
    await expectRefused(await request.post('/api/orders', { data: Buffer.from('not json') }), 400)
  })

  test('refuses more than the stock with 409 and takes nothing', async ({ request }) => {
    await expectRefused(await post(request, [bulb(2), lamp(6)]), 409)
    expect(await stock(request)).toEqual(FULL)
    expect(await orders(request)).toEqual([])
  })

  test('gives the last item to only one of two customers', async ({ request, page }) => {
    await place(request, [lamp(4)])
    const answers = await Promise.all([post(request, [lamp()]), post(page.request, [lamp()])])
    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
  })
})

test.describe('API: price', () => {
  const cases = [
    { name: 'charges shipping under 50.00', items: [lamp()], amounts: [4000, 0, 500, 4500] },
    { name: 'charges shipping at 49.99', items: [shade(), bulb(6)], amounts: [4999, 0, 500, 5499] },
    { name: 'ships free at exactly 50.00', items: [lamp(), bulb(2)], amounts: [5000, 0, 0, 5000] },
    { name: 'judges free shipping after the discount', items: [lamp(), bulb(2)], coupon: 'WELCOME10', amounts: [5000, 500, 500, 5000] },
    { name: 'ships free when the discounted items are over 50.00', items: [lamp(), bulb(4)], coupon: 'WELCOME10', amounts: [6000, 600, 0, 5400] },
    { name: 'never discounts shipping, and rounds to a cent', items: [shade()], coupon: 'WELCOME10', amounts: [1999, 200, 500, 2299] },
  ]
  for (const { name, items, coupon, amounts: [subtotal, discount, shipping, total] } of cases) {
    test(name, async ({ request }) => {
      expect(await place(request, items, coupon)).toMatchObject({ subtotal, discount, shipping, total })
    })
  }
})

test.describe('API: after the order', () => {
  test('cancelling a received order changes its status', async ({ request }) => {
    const { id } = await place(request)
    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
  })

  test('cancelling puts the items back in stock', async ({ request }) => {
    const { id } = await place(request, [lamp(2), bulb(3)])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)
    expect(await stock(request)).toEqual(FULL)
  })

  test('refuses a second cancel and does not restock twice', async ({ request }) => {
    const { id } = await place(request)
    await request.post(`/api/orders/${id}/cancel`)
    const before = await stock(request)
    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stock(request)).toEqual(before)
  })

  test('the warehouse can pack any order, which then cannot be cancelled', async ({ request, page }) => {
    const { id } = await place(request)
    const packed = await page.request.post(`/api/orders/${id}/pack`)
    expect(packed.status()).toBe(200)
    expect(await packed.json()).toMatchObject({ id, status: 'packed' })
    expect(await packed.json()).not.toHaveProperty('customer')
    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect((await stock(request)).lamp).toBe(4)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await place(request)
    await request.post(`/api/orders/${id}/cancel`)
    await expectRefused(await request.post(`/api/orders/${id}/pack`), 409)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'cancelled' })
  })

  test('another customer cannot see or cancel the order', async ({ request, page }) => {
    const { id } = await place(request)
    await expectRefused(await page.request.get(`/api/orders/${id}`), 404)
    await expectRefused(await page.request.post(`/api/orders/${id}/cancel`), 404)
    expect(await orders(page.request)).toEqual([])
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'received' })
  })

  test('answers 404 for an order that does not exist', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/9999'), 404)
    await expectRefused(await request.post('/api/orders/9999/cancel'), 404)
    await expectRefused(await request.post('/api/orders/9999/pack'), 404)
  })

  test('sets a customer cookie once', async ({ request }) => {
    const first = await request.get('/api/products')
    expect(first.headers()['set-cookie']).toMatch(/^customer=.+HttpOnly/)
    const second = await request.get('/api/products')
    expect(second.headers()['set-cookie']).toBeUndefined()
  })
})

test.describe('page', () => {
  const button = (page) => page.getByRole('button', { name: 'Place order' })
  const region = (page) => page.getByRole('region', { name: 'Order' })

  async function order(page, quantities = { 'Desk lamp': 1 }, coupon) {
    for (const [name, qty] of Object.entries(quantities)) await page.getByLabel(name).fill(String(qty))
    if (coupon) await page.getByLabel('Coupon').fill(coupon)
    await button(page).click()
  }

  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await expect(page.getByLabel('Warm bulb')).toBeVisible()
  })

  test('has a field for each product, a coupon field and no order yet', async ({ page }) => {
    for (const name of ['Desk lamp', 'Glass shade', 'Warm bulb', 'Coupon']) {
      await expect(page.getByLabel(name)).toBeVisible()
    }
    await expect(button(page)).toBeEnabled()
    await expect(region(page)).toBeHidden()
  })

  test('confirms an order', async ({ page }) => {
    await order(page)
    await expect(region(page).getByRole('heading')).toHaveText('Order 1048 received')
    await expect(region(page).getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(region(page).getByRole('button', { name: 'Cancel order' })).toBeVisible()
    expect(await orders(page.request)).toMatchObject([{ id: 1048, status: 'received', items: [lamp()] }])
  })

  test('shows the discounted total', async ({ page }) => {
    await order(page, { 'Desk lamp': 1 }, 'WELCOME10')
    await expect(region(page).getByText('Total 41.00', { exact: true })).toBeVisible()
  })

  test('cancels an order', async ({ page }) => {
    await order(page)
    await region(page).getByRole('button', { name: 'Cancel order' }).click()
    await expect(region(page).getByRole('heading')).toHaveText('Order 1048 cancelled')
    await expect(region(page).getByRole('button', { name: 'Cancel order' })).toBeHidden()
  })

  const refusals = [
    { name: 'an empty order', quantities: {}, reason: /at least one/i },
    { name: 'too large a quantity', quantities: { 'Warm bulb': 11 }, reason: /1 to 10/ },
    { name: 'too little stock', quantities: { 'Desk lamp': 6 }, reason: /5.*Desk lamp/ },
    { name: 'an unknown coupon', quantities: { 'Desk lamp': 1 }, coupon: 'FREE', reason: /coupon/i },
  ]
  for (const { name, quantities, coupon, reason } of refusals) {
    test(`says why it refuses ${name}`, async ({ page }) => {
      await order(page, quantities, coupon)
      await expect(page.getByRole('alert')).toHaveText(reason)
      await expect(region(page)).toBeHidden()
      await expect(button(page)).toBeEnabled()
    })
  }

  test('clears the error after a successful order', async ({ page }) => {
    await order(page, { 'Desk lamp': 1 }, 'FREE')
    await expect(page.getByRole('alert')).toHaveText(/coupon/i)
    await page.getByLabel('Coupon').fill('')
    await button(page).click()
    await expect(region(page)).toBeVisible()
    await expect(page.getByRole('alert')).toHaveText('')
  })

  test('says why it cannot cancel a packed order', async ({ page, request }) => {
    await order(page)
    await expect(region(page)).toBeVisible()
    expect((await request.post('/api/orders/1048/pack')).status()).toBe(200)
    await region(page).getByRole('button', { name: 'Cancel order' }).click()
    await expect(page.getByRole('alert')).toHaveText(/no longer be cancelled/i)
  })

  // delay 0 is an instant double-click; 100 ms is closer to a person's.
  for (const delay of [0, 100]) {
    test(`makes one order from a double-click (${delay} ms delay)`, async ({ page }) => {
      await page.getByLabel('Desk lamp').fill('1')
      await button(page).dblclick({ delay })
      await expect(region(page)).toBeVisible()
      // There is no event for "no second order arrived", so allow it time to.
      await page.waitForTimeout(500)
      expect(await orders(page.request)).toHaveLength(1)
      expect((await stock(page.request)).lamp).toBe(4)
    })
  }
})

// Late evening UTC is already the next day in Istanbul.
test.describe('page: order date', () => {
  test.use({ now: '2026-03-05T22:30:00Z' })

  for (const timezoneId of ['America/Los_Angeles', 'Europe/London', 'Asia/Tokyo']) {
    test.describe(`customer in ${timezoneId}`, () => {
      test.use({ timezoneId })

      test('shows the day in Istanbul', async ({ page }) => {
        await page.goto('/')
        await page.getByLabel('Desk lamp').fill('1')
        await page.getByRole('button', { name: 'Place order' }).click()
        await expect(page.getByRole('region', { name: 'Order' }).getByText('Placed on 6 March', { exact: true })).toBeVisible()
      })
    })
  }
})
```

**For the team**

I couldn't run anything here, so these results come from reading the code. I expect two tests to fail, both because of real bugs:

1. **Cancelling doesn't restock** (`cancelling puts the items back in stock`). `cancel()` in `app/server.js` only changes the status. It needs to add each item's quantity back to the product's stock.
2. **A slower double-click makes two orders** (`makes one order from a double-click (100 ms delay)`). The button is disabled only while the request is running, about 20 ms on this server. It is then enabled again with the form still filled, so the second click orders again. Ignoring clicks with `event.detail > 1` or clearing the quantities after success could fix it. The instant double-click test should pass, so on its own it would hide this bug.

The rules leave these open, so the tests don't settle them:

- **Packing twice:** the server answers 200 the second time.
- **The same product listed twice:** the server refuses it with 400.
- **Half-cent discounts:** for a subtotal of 99.95, rounding the discount gives a total one cent lower than rounding the final total would (before shipping, which is free here). The server rounds the discount.
- **First request:** the rules say the cookie is set on the first request, but `/` and `/shop.js` don't set it. The first API call does, so I found no effect on customers, and the cookie test starts with an API call.