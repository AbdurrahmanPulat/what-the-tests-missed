I haven't run this file. From reading the code, I expect **two tests to fail because of real bugs**, described below. Save it one folder below `tests/`, for example `tests/e2e/shop.spec.js`, so that `../shop.js` resolves.

```js
import { test, expect } from '../shop.js'

const item = (sku, qty = 1) => ({ sku, qty })
const place = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function placed(api, items, coupon) {
  const res = await place(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}
async function stock(api) {
  const res = await api.get('/api/products')
  return Object.fromEntries((await res.json()).map((p) => [p.sku, p.stock]))
}
async function myOrders(api) {
  const res = await api.get('/api/orders')
  expect(res.status()).toBe(200)
  return res.json()
}
async function expectRefused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.any(String) })
}

const FULL = { lamp: 5, shade: 8, bulb: 50 }

test.describe('API: products and orders', () => {
  test('lists the products with price in cents and stock', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test.describe('with a set clock', () => {
    test.use({ now: '2026-03-05T10:00:00Z' })

    test('saves the order as received and takes the items from stock', async ({ request }) => {
      const order = await placed(request, [item('lamp', 2), item('bulb', 3)])
      expect(order).toEqual({
        id: expect.any(Number),
        status: 'received',
        placedAt: '2026-03-05T10:00:00.000Z',
        items: [item('lamp', 2), item('bulb', 3)],
        subtotal: 9500,
        discount: 0,
        shipping: 0,
        total: 9500,
      })
      expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })

      const saved = await request.get(`/api/orders/${order.id}`)
      expect(saved.status()).toBe(200)
      expect(await saved.json()).toEqual(order)
      expect(await myOrders(request)).toEqual([order])
    })
  })

  test('gives each order its own number', async ({ request }) => {
    const first = await placed(request, [item('bulb')])
    const second = await placed(request, [item('bulb')])
    expect(second.id).not.toBe(first.id)
  })

  test('accepts a quantity of 10', async ({ request }) => {
    await placed(request, [item('bulb', 10)])
    expect((await stock(request)).bulb).toBe(40)
  })

  const invalid = {
    'no items field': {},
    'an empty list': { items: [] },
    'items that are not a list': { items: 'lamp' },
    'an empty item': { items: [null] },
    'quantity 0': { items: [item('lamp', 0)] },
    'a negative quantity': { items: [item('lamp', -1)] },
    'quantity 11': { items: [item('bulb', 11)] },
    'a fraction': { items: [item('lamp', 1.5)] },
    'a quantity as text': { items: [item('lamp', '2')] },
    'a missing quantity': { items: [{ sku: 'lamp' }] },
    'an unknown product': { items: [item('sofa')] },
    'the same product twice': { items: [item('lamp'), item('lamp')] },
    'a good item next to a bad one': { items: [item('lamp'), item('bulb', 0)] },
    'an unknown coupon': { items: [item('lamp')], coupon: 'FREE100' },
  }
  for (const [name, data] of Object.entries(invalid)) {
    test(`refuses ${name} with 400`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(FULL)
      expect(await myOrders(request)).toEqual([])
    })
  }

  test('refuses a body that is not JSON with 400', async ({ request }) => {
    // A Buffer is sent as it is, without being turned into valid JSON.
    const res = await request.post('/api/orders', { data: Buffer.from('{') })
    await expectRefused(res, 400)
  })
})

test.describe('API: stock', () => {
  test('refuses more than is in stock and takes nothing', async ({ request }) => {
    await expectRefused(await place(request, [item('bulb', 2), item('lamp', 6)]), 409)
    expect(await stock(request)).toEqual(FULL)
    expect(await myOrders(request)).toEqual([])
  })

  test('sells the whole stock, then refuses', async ({ request }) => {
    await placed(request, [item('lamp', 5)])
    expect((await stock(request)).lamp).toBe(0)
    await expectRefused(await place(request, [item('lamp')]), 409)
    expect((await stock(request)).lamp).toBe(0)
  })

  test('gives the last item to only one of two customers', async ({ page, request }) => {
    await placed(request, [item('lamp', 4)])
    await stock(page.request) // the second customer gets a cookie before the race

    const answers = await Promise.all([
      place(request, [item('lamp')]),
      place(page.request, [item('lamp')]),
    ])

    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
  })
})

test.describe('API: price', () => {
  const cases = [
    { name: 'charges shipping below 50.00', items: [item('shade'), item('bulb', 6)], expected: [4999, 0, 500, 5499] },
    { name: 'ships free at exactly 50.00', items: [item('lamp'), item('bulb', 2)], expected: [5000, 0, 0, 5000] },
    { name: 'judges free shipping after the discount', items: [item('lamp'), item('bulb', 2)], coupon: 'WELCOME10', expected: [5000, 500, 500, 5000] },
    { name: 'ships free when still over 50.00 after the discount', items: [item('lamp'), item('bulb', 4)], coupon: 'WELCOME10', expected: [6000, 600, 0, 5400] },
    { name: 'does not discount shipping', items: [item('lamp')], coupon: 'WELCOME10', expected: [4000, 400, 500, 4100] },
    // 10% of 19.99 is 199.9 cents, which rounds to 200
    { name: 'rounds the discount to the nearest cent', items: [item('shade')], coupon: 'WELCOME10', expected: [1999, 200, 500, 2299] },
  ]
  for (const { name, items, coupon, expected } of cases) {
    test(name, async ({ request }) => {
      const { subtotal, discount, shipping, total } = await placed(request, items, coupon)
      expect([subtotal, discount, shipping, total]).toEqual(expected)
    })
  }
})

test.describe('API: after the order', () => {
  test('cancels a received order and restocks it only once', async ({ request }) => {
    const { id } = await placed(request, [item('lamp', 2), item('bulb', 3)])

    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
    expect(await stock(request)).toEqual(FULL)

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stock(request)).toEqual(FULL)
  })

  test('lets the warehouse pack an order, which then cannot be cancelled', async ({ page, request }) => {
    const { id } = await placed(request, [item('lamp')])

    const packed = await page.request.post(`/api/orders/${id}/pack`) // not the owner
    expect(packed.status()).toBe(200)
    expect(await packed.json()).toMatchObject({ id, status: 'packed' })

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect((await stock(request)).lamp).toBe(4)
    expect((await myOrders(request))[0].status).toBe('packed')
  })

  test('does not pack a cancelled order', async ({ request }) => {
    const { id } = await placed(request, [item('lamp')])
    await request.post(`/api/orders/${id}/cancel`)

    await expectRefused(await request.post(`/api/orders/${id}/pack`), 409)
    expect((await myOrders(request))[0].status).toBe('cancelled')
  })

  test('hides an order from other customers', async ({ page, request }) => {
    const { id } = await placed(request, [item('lamp')])

    await expectRefused(await page.request.get(`/api/orders/${id}`), 404)
    await expectRefused(await page.request.post(`/api/orders/${id}/cancel`), 404)
    expect(await myOrders(page.request)).toEqual([])

    expect((await myOrders(request))[0].status).toBe('received')
    expect((await stock(request)).lamp).toBe(4)
  })

  test('answers 404 for an order that does not exist', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/999999'), 404)
    await expectRefused(await request.post('/api/orders/999999/pack'), 404)
    await expectRefused(await request.post('/api/orders/999999/cancel'), 404)
  })

  test('recognises a customer by a cookie the page cannot read', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.headers()['set-cookie']).toMatch(/^customer=[^;]+;.*HttpOnly/)
    const again = await request.get('/api/products')
    expect(again.headers()['set-cookie']).toBeUndefined()
  })
})

test.describe('page', () => {
  const button = (page) => page.getByRole('button', { name: 'Place order' })
  const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })
  const confirmation = (page) => page.getByRole('region', { name: 'Order' })

  async function order(page, quantities, coupon) {
    await page.goto('/')
    for (const [label, qty] of Object.entries(quantities)) await page.getByLabel(label).fill(String(qty))
    if (coupon) await page.getByLabel('Coupon').fill(coupon)
    await button(page).click()
  }

  test('confirms an order with its number and total', async ({ page }) => {
    await order(page, { 'Desk lamp': 1 })

    await expect(confirmation(page).getByRole('heading')).toHaveText(/^Order \d+ received$/)
    const [saved] = await myOrders(page.request)
    await expect(confirmation(page).getByRole('heading')).toHaveText(`Order ${saved.id} received`)
    await expect(confirmation(page).getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(cancelButton(page)).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('applies a coupon', async ({ page }) => {
    await order(page, { 'Desk lamp': 1 }, 'WELCOME10')
    await expect(confirmation(page).getByText('Total 41.00', { exact: true })).toBeVisible()
  })

  test('cancels an order and restocks it', async ({ page }) => {
    await order(page, { 'Desk lamp': 2 })
    await cancelButton(page).click()

    await expect(confirmation(page).getByRole('heading')).toHaveText(/^Order \d+ cancelled$/)
    await expect(cancelButton(page)).toBeHidden()
    expect((await stock(page.request)).lamp).toBe(5)
  })

  const refusals = [
    { name: 'too little stock', quantities: { 'Desk lamp': 6 }, message: /Only 5 of Desk lamp left/ },
    { name: 'a quantity over 10', quantities: { 'Warm bulb': 11 }, message: /1 to 10/ },
    { name: 'a quantity of 0', quantities: { 'Warm bulb': 0 }, message: /1 to 10/ },
    { name: 'an unknown coupon', quantities: { 'Desk lamp': 1 }, coupon: 'NOPE', message: /coupon/i },
    { name: 'an empty order', quantities: {}, message: /at least one product/i },
  ]
  for (const { name, quantities, coupon, message } of refusals) {
    test(`says why it refuses ${name}`, async ({ page }) => {
      await order(page, quantities, coupon)

      await expect(page.getByRole('alert')).toHaveText(message)
      await expect(confirmation(page)).toBeHidden()
      expect(await myOrders(page.request)).toEqual([])
    })
  }

  test('clears the error and allows another try', async ({ page }) => {
    await order(page, { 'Desk lamp': 6 })
    await expect(page.getByRole('alert')).toHaveText(/left/)

    await page.getByLabel('Desk lamp').fill('1')
    await button(page).click()

    await expect(confirmation(page)).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('says why a packed order cannot be cancelled', async ({ page, request }) => {
    await order(page, { 'Desk lamp': 1 })
    await expect(confirmation(page)).toBeVisible()
    const [saved] = await myOrders(page.request)
    expect((await request.post(`/api/orders/${saved.id}/pack`)).status()).toBe(200)

    await cancelButton(page).click()

    await expect(page.getByRole('alert')).toHaveText(/no longer be cancelled/)
    expect((await myOrders(page.request))[0].status).toBe('packed')
  })

  // People double-click at different speeds, often slower than the shop answers.
  for (const gap of [0, 150]) {
    test(`makes one order on a double-click with ${gap} ms between clicks`, async ({ page }) => {
      await page.goto('/')
      await page.getByLabel('Desk lamp').fill('1')
      await button(page).scrollIntoViewIfNeeded()
      const box = await button(page).boundingBox()

      // Raw mouse events, so the second click does not wait for the button to be enabled.
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await page.waitForTimeout(gap)
      await page.mouse.down({ clickCount: 2 })
      await page.mouse.up({ clickCount: 2 })

      await expect(confirmation(page)).toBeVisible()
      await page.waitForTimeout(500) // give a wrong second order time to arrive
      expect(await myOrders(page.request)).toHaveLength(1)
      expect((await stock(page.request)).lamp).toBe(4)
    })
  }
})

test.describe('page: day of the order, for a customer far from Istanbul', () => {
  test.use({ timezoneId: 'America/Los_Angeles' })

  for (const [now, day] of [['2026-03-04T20:59:59Z', '4 March'], ['2026-03-04T21:00:00Z', '5 March']]) {
    test.describe(`at ${now}`, () => {
      test.use({ now })

      test(`shows ${day}`, async ({ page }) => {
        await page.goto('/')
        await page.getByLabel('Desk lamp').fill('1')
        await page.getByRole('button', { name: 'Place order' }).click()

        await expect(page.getByText(`Placed on ${day}`, { exact: true })).toBeVisible()
      })
    })
  }
})
```

**Expected failures**

1. **`rounds the discount to the nearest cent`:** `app/server.js` uses `Math.floor` for the discount, but the rules say to round to the nearest cent. One shade with `WELCOME10` costs 23.00 instead of 22.99. `Math.round` fixes it.
2. **`makes one order on a double-click with 150 ms between clicks`:** `app/public/shop.js` re-enables the button as soon as the answer arrives, so a second click after that places another order. The instant double-click should pass, so a plain `dblclick()` test would miss this. One possible fix is to ignore submit clicks where `event.detail > 1`.

**Worth raising with the team**

- **Anyone can pack any order.** `/pack` has no warehouse authentication, and order numbers are sequential. A stranger could pack other people's orders and stop them from cancelling. The rules say it works for every order, but not who may call it.
- **The cookie comes slightly later than the rules say.** `/` and `/shop.js` don't set it; the first API call does. I tested the cookie through the API only.
- **Some behaviour isn't in the rules:**
  - Listing the same product twice is refused with 400. The tests expect this, so please confirm it's intended.
  - Packing an already packed order returns 200. I didn't test it.