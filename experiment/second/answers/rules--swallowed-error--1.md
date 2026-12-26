```js
import { test, expect } from '../shop.js'

// --- helpers ---------------------------------------------------------------

const item = (sku, qty = 1) => ({ sku, qty })
const post = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function place(api, items, coupon) {
  const res = await post(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stock(api) {
  const res = await api.get('/api/products')
  expect(res.status()).toBe(200)
  return Object.fromEntries((await res.json()).map((p) => [p.sku, p.stock]))
}

const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 }

async function expectRefused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.stringMatching(/\S/) })
}

const orderRegion = (page) => page.getByRole('region', { name: 'Order' })
const placeButton = (page) => page.getByRole('button', { name: 'Place order' })
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })

// Presses a button and returns the server's answer to the POST it causes.
async function pressAndWait(page, button) {
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST'),
    button.click(),
  ])
  return res
}

// --- API -------------------------------------------------------------------

test.describe('API: products and placing orders', () => {
  test('lists the products with prices in cents and their stock', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('saves a received order and takes the items from stock', async ({ request }) => {
    const order = await place(request, [item('lamp', 2), item('bulb', 3)])
    expect(order).toEqual({
      id: expect.any(Number),
      status: 'received',
      placedAt: expect.any(String),
      items: [item('lamp', 2), item('bulb', 3)],
      subtotal: 9500,
      discount: 0,
      shipping: 0,
      total: 9500,
    })
    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toEqual(order)
    expect(await (await request.get('/api/orders')).json()).toEqual([order])
    expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
  })

  test('accepts a quantity of 10', async ({ request }) => {
    await place(request, [item('bulb', 10)])
    expect((await stock(request)).bulb).toBe(40)
  })

  const invalid = [
    ['no items field', {}],
    ['an empty list of items', { items: [] }],
    ['items that are not a list', { items: 'lamp' }],
    ['a null item', { items: [null] }],
    ['an unknown product', { items: [item('sofa')] }],
    ['the same product twice', { items: [item('lamp'), item('lamp')] }],
    ['quantity 0', { items: [item('bulb', 0)] }],
    ['a negative quantity', { items: [item('bulb', -1)] }],
    ['quantity 11', { items: [item('bulb', 11)] }],
    ['a fractional quantity', { items: [item('bulb', 1.5)] }],
    ['a quantity given as text', { items: [item('bulb', '2')] }],
    ['a missing quantity', { items: [{ sku: 'bulb' }] }],
    ['one good and one bad item', { items: [item('lamp'), item('bulb', 11)] }],
    ['an unknown coupon', { items: [item('lamp')], coupon: 'WELCOME99' }],
  ]
  for (const [name, data] of invalid) {
    test(`refuses ${name} with 400 and takes nothing`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(FULL_STOCK)
      expect(await (await request.get('/api/orders')).json()).toEqual([])
    })
  }

  test('refuses a body that is not JSON with 400', async ({ request }) => {
    // A Buffer is sent as it is, without being turned into valid JSON.
    await expectRefused(await request.post('/api/orders', { data: Buffer.from('{not json') }), 400)
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('refuses more than the stock with 409 and takes nothing, not even the other items', async ({ request }) => {
    await expectRefused(await post(request, [item('bulb', 2), item('lamp', 6)]), 409)
    expect(await stock(request)).toEqual(FULL_STOCK)
    expect(await (await request.get('/api/orders')).json()).toEqual([])
  })

  test('gives the last item to only one of two customers ordering at once', async ({ page, request }) => {
    await place(request, [item('lamp', 4)])

    const answers = await Promise.all([
      post(request, [item('lamp')]),
      post(page.request, [item('lamp')]),
    ])

    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
  })
})

test.describe('API: price', () => {
  const prices = [
    ['charges shipping below 50.00', [item('shade'), item('bulb', 6)], undefined,
      { subtotal: 4999, discount: 0, shipping: 500, total: 5499 }],
    ['ships free at exactly 50.00', [item('bulb', 10)], undefined,
      { subtotal: 5000, discount: 0, shipping: 0, total: 5000 }],
    ['rounds the discount to the nearest cent and does not discount shipping', [item('shade')], 'WELCOME10',
      { subtotal: 1999, discount: 200, shipping: 500, total: 2299 }],
    ['charges shipping when the discount takes the items below 50.00', [item('lamp'), item('bulb', 3)], 'WELCOME10',
      { subtotal: 5500, discount: 550, shipping: 500, total: 5450 }],
    ['ships free when the items are still over 50.00 after the discount', [item('lamp'), item('bulb', 4)], 'WELCOME10',
      { subtotal: 6000, discount: 600, shipping: 0, total: 5400 }],
  ]
  for (const [name, items, coupon, amounts] of prices) {
    test(name, async ({ request }) => {
      expect(await place(request, items, coupon)).toMatchObject(amounts)
    })
  }
})

test.describe('API: after the order', () => {
  test('cancelling a received order puts the items back, only once', async ({ request }) => {
    const order = await place(request, [item('lamp', 2), item('shade')])

    const res = await request.post(`/api/orders/${order.id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual({ ...order, status: 'cancelled' })
    expect(await stock(request)).toEqual(FULL_STOCK)

    await expectRefused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('the warehouse can pack any order, and a packed order cannot be cancelled', async ({ page, request }) => {
    const order = await place(request, [item('lamp')])

    // page.request is a different customer, standing in for the warehouse.
    const packed = await page.request.post(`/api/orders/${order.id}/pack`)
    expect(packed.status()).toBe(200)
    expect(await packed.json()).toEqual({ ...order, status: 'packed' })

    await expectRefused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toMatchObject({ status: 'packed' })
    expect((await stock(request)).lamp).toBe(4)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const order = await place(request, [item('lamp')])
    expect((await request.post(`/api/orders/${order.id}/cancel`)).status()).toBe(200)

    expect((await request.post(`/api/orders/${order.id}/pack`)).ok()).toBe(false)
    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toMatchObject({ status: 'cancelled' })
  })

  test('another customer cannot see or cancel an order', async ({ page, request }) => {
    const order = await place(request, [item('lamp')])

    await expectRefused(await page.request.get(`/api/orders/${order.id}`), 404)
    await expectRefused(await page.request.post(`/api/orders/${order.id}/cancel`), 404)
    expect(await (await page.request.get('/api/orders')).json()).toEqual([])

    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toEqual(order)
    expect((await stock(request)).lamp).toBe(4)
  })

  test('an order that does not exist is 404', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/999999'), 404)
    await expectRefused(await request.post('/api/orders/999999/cancel'), 404)
    await expectRefused(await request.post('/api/orders/999999/pack'), 404)
  })
})

// --- Page ------------------------------------------------------------------

test.describe('page: ordering', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('has a number field per product, a coupon field and a button', async ({ page }) => {
    for (const name of ['Desk lamp', 'Glass shade', 'Warm bulb']) {
      await expect(page.getByRole('spinbutton', { name })).toBeVisible()
    }
    await expect(page.getByLabel('Coupon')).toBeVisible()
    await expect(placeButton(page)).toBeEnabled()
    await expect(orderRegion(page)).toBeHidden()
  })

  test('shows the confirmation, then cancels the order', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await placeButton(page).click()

    const region = orderRegion(page)
    await expect(region.getByRole('heading')).toHaveText('Order 1048 received')
    await expect(region.getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(region.getByText(/^Placed on \d{1,2} \p{L}+$/u)).toBeVisible()

    await cancelButton(page).click()

    await expect(region.getByRole('heading')).toHaveText('Order 1048 cancelled')
    await expect(cancelButton(page)).toBeHidden()
    expect(await stock(page.request)).toEqual(FULL_STOCK)
  })

  test('applies the coupon typed into the form', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByLabel('Coupon').fill('WELCOME10')
    await placeButton(page).click()

    await expect(orderRegion(page).getByText('Total 41.00', { exact: true })).toBeVisible()
  })

  test('a double click makes one order', async ({ page }) => {
    let posts = 0
    page.on('request', (r) => { if (r.method() === 'POST') posts++ })

    await page.getByLabel('Desk lamp').fill('1')
    await placeButton(page).dblclick()

    await expect(orderRegion(page).getByRole('heading')).toHaveText('Order 1048 received')
    await expect(placeButton(page)).toBeEnabled()
    expect(posts).toBe(1)
    expect(await (await page.request.get('/api/orders')).json()).toHaveLength(1)
    expect((await stock(page.request)).lamp).toBe(4)
  })
})

test.describe('page: refusals are shown to the customer', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('says why an unknown coupon is refused', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByLabel('Coupon').fill('NOPE')
    const res = await pressAndWait(page, placeButton(page))
    expect(res.status()).toBe(400)

    await expect(page.getByRole('alert')).toHaveText((await res.json()).error)
    await expect(orderRegion(page)).toBeHidden()
    await expect(placeButton(page)).toBeEnabled()
  })

  test('says why an order for more than the stock is refused', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('6')
    const res = await pressAndWait(page, placeButton(page))
    expect(res.status()).toBe(409)

    await expect(page.getByRole('alert')).toHaveText((await res.json()).error)
    await expect(orderRegion(page)).toBeHidden()
  })

  test('says why a packed order cannot be cancelled', async ({ page, request }) => {
    await page.getByLabel('Desk lamp').fill('1')
    const placed = await pressAndWait(page, placeButton(page))
    const { id } = await placed.json()
    await expect(cancelButton(page)).toBeVisible()
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)

    const res = await pressAndWait(page, cancelButton(page))
    expect(res.status()).toBe(409)

    await expect(page.getByRole('alert')).toHaveText((await res.json()).error)
  })
})

test.describe('page: the day of the order is the day in Istanbul', () => {
  // 22:30 UTC on 4 March is 01:30 on 5 March in Istanbul, and still 4 March in Los Angeles.
  test.use({ now: '2026-03-04T22:30:00Z', timezoneId: 'America/Los_Angeles' })

  test('shows 5 March to a customer in Los Angeles', async ({ page }) => {
    await page.goto('/')
    await page.getByLabel('Desk lamp').fill('1')
    await placeButton(page).click()

    await expect(orderRegion(page).getByText('Placed on 5 March', { exact: true })).toBeVisible()
  })
})
```

**For the team**

I couldn't run anything here, so these results come from reading the code.

**Where to save it:** because of the `../shop.js` import, the file has to sit one folder below `tests/`, for example `tests/e2e/shop.spec.js`.

**Expected failures: the three "refusals are shown to the customer" tests.** This is a bug in the app. In `app/public/shop.js`, `attempt` clears the alert, but on failure it only calls `console.warn`, so the customer never sees why. The likely fix:

```js
catch (e) { $('[role=alert]').textContent = e.message }
```

I expect the other tests to pass.

**A smaller mismatch, not tested:** the rules say the cookie is set on the first request. The server returns `/` and `/shop.js` before it reaches the cookie code, so the cookie is first set on an API call. The page calls the API as soon as it loads, so I don't expect customers to notice. Either the rule or the server could be adjusted.

**A question the rules don't answer:** what should happen when an already packed order is packed again? The server currently answers 200. I left this untested until someone decides.