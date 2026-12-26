```js
// tests/e2e/shop.spec.js (from any folder one level below tests/, '../shop.js' resolves to tests/shop.js)
import { test, expect } from '../shop.js'

const line = (sku, qty = 1) => ({ sku, qty })
const order = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function placed(api, items, coupon) {
  const res = await order(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stock(api) {
  const products = await (await api.get('/api/products')).json()
  return Object.fromEntries(products.map((p) => [p.sku, p.stock]))
}

const orders = async (api) => (await api.get('/api/orders')).json()
const fullStock = { lamp: 5, shade: 8, bulb: 50 }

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

  test.describe('with a fixed clock', () => {
    test.use({ now: '2026-03-05T10:00:00Z' })

    test('saves a received order and takes the items from stock', async ({ request }) => {
      const made = await placed(request, [line('lamp', 2), line('bulb', 3)])
      expect(made).toEqual({
        id: expect.any(Number),
        status: 'received',
        placedAt: '2026-03-05T10:00:00.000Z',
        items: [line('lamp', 2), line('bulb', 3)],
        subtotal: 9500,
        discount: 0,
        shipping: 0,
        total: 9500,
      })
      const saved = await request.get(`/api/orders/${made.id}`)
      expect(saved.status()).toBe(200)
      expect(await saved.json()).toEqual(made)
      expect(await orders(request)).toEqual([made])
      expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
    })
  })

  test('accepts the smallest and largest quantity', async ({ request }) => {
    await placed(request, [line('bulb', 1)])
    await placed(request, [line('bulb', 10)])
    expect((await stock(request)).bulb).toBe(39)
  })

  test('allows buying exactly what is in stock', async ({ request }) => {
    await placed(request, [line('lamp', 5)])
    expect((await stock(request)).lamp).toBe(0)
    await expectRefused(await order(request, [line('lamp')]), 409)
  })

  test('refuses more than the stock and takes nothing, not even the other items', async ({ request }) => {
    await expectRefused(await order(request, [line('bulb', 2), line('lamp', 6)]), 409)
    expect(await stock(request)).toEqual(fullStock)
    expect(await orders(request)).toEqual([])
  })

  const invalid = {
    'no items field': {},
    'an empty list': { items: [] },
    'items that are not a list': { items: 'lamp' },
    'a null item': { items: [null] },
    'an unknown product': { items: [line('sofa')] },
    'the same product twice': { items: [line('bulb', 10), line('bulb', 10)] },
    'quantity 0': { items: [line('bulb', 0)] },
    'quantity 11': { items: [line('bulb', 11)] },
    'a negative quantity': { items: [line('bulb', -1)] },
    'a fraction': { items: [line('bulb', 1.5)] },
    'a quantity as text': { items: [line('bulb', '2')] },
    'a missing quantity': { items: [{ sku: 'bulb' }] },
    'one good and one bad item': { items: [line('lamp'), line('bulb', 11)] },
    'an unknown coupon': { items: [line('lamp')], coupon: 'FREE100' },
  }
  for (const [name, data] of Object.entries(invalid)) {
    test(`refuses ${name} with 400`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(fullStock)
      expect(await orders(request)).toEqual([])
    })
  }

  test('refuses a body that is not JSON', async ({ request }) => {
    await expectRefused(await request.post('/api/orders', { data: Buffer.from('{') }), 400)
  })

  test('gives the last item to only one of two simultaneous customers', async ({ request, playwright, baseURL }) => {
    const other = await playwright.request.newContext({ baseURL })
    await placed(request, [line('lamp', 4)])
    await other.get('/api/products') // so both already are customers

    const answers = await Promise.all([order(request, [line('lamp')]), order(other, [line('lamp')])])

    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
    await other.dispose()
  })
})

test.describe('API: price', () => {
  const cases = [
    { name: 'shipping is charged below 50.00', items: [line('lamp')], amounts: [4000, 0, 500, 4500] },
    { name: 'shipping is charged at 49.99', items: [line('shade'), line('bulb', 6)], amounts: [4999, 0, 500, 5499] },
    { name: 'shipping is free at exactly 50.00', items: [line('lamp'), line('bulb', 2)], amounts: [5000, 0, 0, 5000] },
    { name: 'the discount is rounded and leaves shipping alone', items: [line('shade')], coupon: 'WELCOME10', amounts: [1999, 200, 500, 2299] },
    { name: 'half a cent of discount rounds up', items: [line('shade', 5)], coupon: 'WELCOME10', amounts: [9995, 1000, 0, 8995] },
    { name: 'free shipping is judged after the discount', items: [line('lamp'), line('bulb', 3)], coupon: 'WELCOME10', amounts: [5500, 550, 500, 5450] },
    { name: 'shipping stays free when enough is left after the discount', items: [line('lamp'), line('bulb', 4)], coupon: 'WELCOME10', amounts: [6000, 600, 0, 5400] },
  ]
  for (const { name, items, coupon, amounts: [subtotal, discount, shipping, total] } of cases) {
    test(name, async ({ request }) => {
      expect(await placed(request, items, coupon)).toMatchObject({ subtotal, discount, shipping, total })
    })
  }
})

test.describe('API: after the order', () => {
  test('packs a received order, also when another customer (the warehouse) calls', async ({ request, page }) => {
    const { id } = await placed(request, [line('lamp')])
    const res = await page.request.post(`/api/orders/${id}/pack`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'packed' })
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'packed' })
  })

  test('cancels a received order', async ({ request }) => {
    const { id } = await placed(request, [line('lamp')])
    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'cancelled' })
  })

  test('cancelling puts every item back in stock', async ({ request }) => {
    const { id } = await placed(request, [line('lamp', 2), line('bulb', 3)])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)
    expect(await stock(request)).toEqual(fullStock)
  })

  test('refuses a second cancel and leaves the stock alone', async ({ request }) => {
    const { id } = await placed(request, [line('lamp', 2)])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)
    const before = await stock(request)
    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stock(request)).toEqual(before)
  })

  test('refuses to cancel a packed order', async ({ request }) => {
    const { id } = await placed(request, [line('lamp', 2)])
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)
    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect((await stock(request)).lamp).toBe(3)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'packed' })
  })

  test('does not pack a cancelled order', async ({ request }) => {
    const { id } = await placed(request, [line('lamp')])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)
    expect((await request.post(`/api/orders/${id}/pack`)).ok()).toBe(false)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'cancelled' })
  })

  test('hides an order from other customers, who cannot cancel it', async ({ request, page }) => {
    const { id } = await placed(request, [line('lamp')])
    await expectRefused(await page.request.get(`/api/orders/${id}`), 404)
    await expectRefused(await page.request.post(`/api/orders/${id}/cancel`), 404)
    expect(await orders(page.request)).toEqual([])
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'received' })
  })

  test('answers 404 for an order that does not exist', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/999999'), 404)
    await expectRefused(await request.post('/api/orders/999999/cancel'), 404)
    await expectRefused(await request.post('/api/orders/999999/pack'), 404)
  })

  test('never sends the customer id in an order', async ({ request }) => {
    const made = await placed(request, [line('lamp')])
    const one = await (await request.get(`/api/orders/${made.id}`)).json()
    for (const seen of [made, one, ...(await orders(request))]) expect(seen).not.toHaveProperty('customer')
  })
})

const field = (page, name) => page.getByLabel(name, { exact: true })
const placeButton = (page) => page.getByRole('button', { name: 'Place order' })
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })
const confirmation = (page) => page.getByRole('region', { name: 'Order' })

async function buy(page, quantities, coupon) {
  await page.goto('/')
  for (const [name, qty] of Object.entries(quantities)) await field(page, name).fill(String(qty))
  if (coupon) await field(page, 'Coupon').fill(coupon)
  await placeButton(page).click()
}

test.describe('page', () => {
  test('shows a field for each product, a coupon field and no order yet', async ({ page }) => {
    await page.goto('/')
    for (const name of ['Desk lamp', 'Glass shade', 'Warm bulb']) await expect(field(page, name)).toBeVisible()
    await expect(field(page, 'Coupon')).toBeVisible()
    await expect(placeButton(page)).toBeEnabled()
    await expect(confirmation(page)).toBeHidden()
  })

  test('confirms an order with its number and total', async ({ page }) => {
    await buy(page, { 'Desk lamp': 1 })
    await expect(confirmation(page).getByRole('heading')).toHaveText(/^Order \d+ received$/)
    await expect(confirmation(page).getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(cancelButton(page)).toBeVisible()
    const [saved] = await orders(page.request)
    await expect(confirmation(page).getByRole('heading')).toHaveText(`Order ${saved.id} received`)
    expect(saved).toMatchObject({ status: 'received', items: [line('lamp')] })
  })

  test('sends several items and the coupon', async ({ page }) => {
    await buy(page, { 'Desk lamp': 1, 'Warm bulb': 3 }, 'WELCOME10')
    await expect(confirmation(page).getByText('Total 54.50', { exact: true })).toBeVisible()
  })

  test('cancels the order', async ({ page }) => {
    await buy(page, { 'Desk lamp': 1 })
    await cancelButton(page).click()
    await expect(confirmation(page).getByRole('heading')).toHaveText(/^Order \d+ cancelled$/)
    await expect(cancelButton(page)).toBeHidden()
  })

  const refusals = [
    { name: 'too little stock', quantities: { 'Desk lamp': 6 }, why: /5.*Desk lamp/ },
    { name: 'a quantity above 10', quantities: { 'Warm bulb': 11 }, why: /1 to 10/ },
    { name: 'a quantity of 0', quantities: { 'Warm bulb': 0 }, why: /1 to 10/ },
    { name: 'an empty order', quantities: {}, why: /at least one/i },
    { name: 'an unknown coupon', quantities: { 'Desk lamp': 1 }, coupon: 'NOPE', why: /coupon/i },
  ]
  for (const { name, quantities, coupon, why } of refusals) {
    test(`says why it refuses ${name}`, async ({ page }) => {
      await buy(page, quantities, coupon)
      await expect(page.getByRole('alert')).toHaveText(why)
      await expect(confirmation(page)).toBeHidden()
      await expect(placeButton(page)).toBeEnabled()
      expect(await orders(page.request)).toEqual([])
    })
  }

  test('clears the error once the order is corrected', async ({ page }) => {
    await buy(page, { 'Desk lamp': 6 })
    await expect(page.getByRole('alert')).not.toBeEmpty()
    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).click()
    await expect(confirmation(page)).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('says why a packed order cannot be cancelled', async ({ page }) => {
    await buy(page, { 'Desk lamp': 1 })
    await expect(confirmation(page)).toBeVisible()
    const [{ id }] = await orders(page.request)
    expect((await page.request.post(`/api/orders/${id}/pack`)).status()).toBe(200)
    await cancelButton(page).click()
    await expect(page.getByRole('alert')).toHaveText(/cancel/i)
  })

  // delay is the time the button is held, and the pause between the two clicks
  for (const delay of [0, 100]) {
    test(`a double-click makes one order (${delay} ms between clicks)`, async ({ page }) => {
      await page.goto('/')
      await field(page, 'Desk lamp').fill('1')
      await placeButton(page).dblclick({ delay })
      await expect(confirmation(page)).toBeVisible()
      await expect(placeButton(page)).toBeEnabled() // any second request has finished
      expect(await orders(page.request)).toHaveLength(1)
      expect((await stock(page.request)).lamp).toBe(4)
    })
  }
})

const days = [
  { where: 'behind Istanbul', timezoneId: 'America/Los_Angeles', now: '2026-03-04T22:30:00Z', day: '5 March' },
  { where: 'ahead of Istanbul', timezoneId: 'Asia/Tokyo', now: '2026-03-05T20:00:00Z', day: '5 March' },
]
for (const { where, timezoneId, now, day } of days) {
  test.describe(`customer ${where}`, () => {
    test.use({ timezoneId, now })

    test('sees the day in Istanbul', async ({ page }) => {
      await buy(page, { 'Desk lamp': 1 })
      await expect(confirmation(page).getByText(`Placed on ${day}`, { exact: true })).toBeVisible()
    })
  })
}
```

I haven't run these tests. The expectations come from the rules, and the predictions below come from reading the code.

**Two tests should fail, both because of real bugs:**

1. **`cancelling puts every item back in stock`:** `cancel()` in `app/server.js` changes the status but never returns the items. A fix is to add this after the status check:
   ```js
   for (const i of order.items) products.get(i.sku).stock += i.qty
   ```
2. **`a double-click makes one order (100 ms between clicks)`:** the button is disabled only while the request runs, about 20 ms here. A slower second click finds it enabled again and places a second order. The 0 ms version should pass, so an ordinary `dblclick()` would miss this. One fix is to call `preventDefault()` on button clicks where `event.detail > 1`.

**For the team to decide:**

- **Anyone can pack any order.** `POST /api/orders/:id/pack` has no warehouse authentication and returns the order. A customer can guess the sequential numbers, see other people's orders and stop them from being cancelled. The API table says it works for every order, but this conflicts with "customers only see their own orders". I would treat it as a security problem. No test here requires it to be blocked.
- **The page request sets no cookie.** `/` and `/shop.js` return before the cookie code, although the rules say it is set on the first request. The page's first API call sets it, so I didn't write a test for this.
- **Packing an already packed order** returns 200. The rules don't say whether it should, so it isn't tested.
- **Listing a product twice** is expected to give 400. The server does this and it stops people getting around the limit of 10, but the rules don't say it. Please add it to `docs/rules.md` if it's intended.