Save this in a subfolder of `tests/`, for example `tests/e2e/shop.spec.js`, so that `../shop.js` resolves.

```js
import { test, expect } from '../shop.js'

const item = (sku, qty) => ({ sku, qty })
const place = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function placed(api, items, coupon) {
  const res = await place(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stock(api) {
  const products = await (await api.get('/api/products')).json()
  return Object.fromEntries(products.map((p) => [p.sku, p.stock]))
}

const orders = async (api) => (await api.get('/api/orders')).json()
const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 }

async function expectRefused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.stringMatching(/\S/) })
}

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

  test('saves a new order as received and takes the items from stock', async ({ request }) => {
    const order = await placed(request, [item('lamp', 2), item('bulb', 3)])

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
    expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toEqual(order)
    expect(await orders(request)).toEqual([order])
  })

  for (const qty of [1, 10]) {
    test(`accepts a quantity of ${qty}`, async ({ request }) => {
      await placed(request, [item('bulb', qty)])
      expect((await stock(request)).bulb).toBe(50 - qty)
    })
  }

  const invalid = {
    'no body fields': {},
    'no items': { items: [] },
    'items that are not a list': { items: 'lamp' },
    'an empty item': { items: [null] },
    'an unknown product': { items: [item('sofa', 1)] },
    'a quantity of 0': { items: [item('bulb', 0)] },
    'a quantity of 11': { items: [item('bulb', 11)] },
    'a negative quantity': { items: [item('bulb', -1)] },
    'a fraction': { items: [item('bulb', 1.5)] },
    'a quantity as text': { items: [item('bulb', '2')] },
    'a missing quantity': { items: [{ sku: 'bulb' }] },
    'one bad item among good ones': { items: [item('lamp', 1), item('bulb', 11)] },
    'an unknown coupon': { items: [item('lamp', 1)], coupon: 'WELCOME50' },
  }
  for (const [what, data] of Object.entries(invalid)) {
    test(`refuses ${what} with 400`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(FULL_STOCK)
      expect(await orders(request)).toEqual([])
    })
  }

  test('refuses a body that is not JSON with 400', async ({ request }) => {
    const res = await request.post('/api/orders', {
      headers: { 'content-type': 'application/json' },
      data: Buffer.from('{not json'),
    })
    await expectRefused(res, 400)
  })

  test('refuses more than the stock with 409 and takes nothing', async ({ request }) => {
    await expectRefused(await place(request, [item('bulb', 2), item('lamp', 6)]), 409)
    expect(await stock(request)).toEqual(FULL_STOCK)
    expect(await orders(request)).toEqual([])
  })

  test('sells all of the stock, then no more', async ({ request }) => {
    await placed(request, [item('lamp', 5)])
    await expectRefused(await place(request, [item('lamp', 1)]), 409)
    expect((await stock(request)).lamp).toBe(0)
  })

  test('gives the last item to only one of two customers', async ({ request, page }) => {
    await placed(request, [item('lamp', 4)])

    const answers = await Promise.all([
      place(request, [item('lamp', 1)]),
      place(page.request, [item('lamp', 1)]),
    ])

    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
  })
})

test.describe('API: price', () => {
  const cases = [
    { what: 'charges shipping below 50.00', items: [item('shade', 2), item('bulb', 2)], expected: [4998, 0, 500, 5498] },
    { what: 'ships free at exactly 50.00', items: [item('bulb', 10)], expected: [5000, 0, 0, 5000] },
    { what: 'takes 10% off the items, not the shipping', items: [item('lamp', 1)], coupon: 'WELCOME10', expected: [4000, 400, 500, 4100] },
    { what: 'decides free shipping after the discount', items: [item('lamp', 1), item('bulb', 3)], coupon: 'WELCOME10', expected: [5500, 550, 500, 5450] },
    { what: 'ships free when the discounted items reach over 50.00', items: [item('lamp', 1), item('bulb', 4)], coupon: 'WELCOME10', expected: [6000, 600, 0, 5400] },
    { what: 'rounds the discount to the nearest cent', items: [item('shade', 1)], coupon: 'WELCOME10', expected: [1999, 200, 500, 2299] },
  ]
  for (const { what, items, coupon, expected } of cases) {
    test(what, async ({ request }) => {
      const { subtotal, discount, shipping, total } = await placed(request, items, coupon)
      expect([subtotal, discount, shipping, total]).toEqual(expected)
    })
  }
})

test.describe('API: after the order', () => {
  test('cancelling puts the items back, only once', async ({ request }) => {
    const { id } = await placed(request, [item('lamp', 2), item('bulb', 3)])

    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect((await res.json()).status).toBe('cancelled')
    expect(await stock(request)).toEqual(FULL_STOCK)

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('a packed order cannot be cancelled', async ({ request, page }) => {
    const { id } = await placed(request, [item('lamp', 2)])

    // page.request is a different customer, standing in for the warehouse.
    const packed = await page.request.post(`/api/orders/${id}/pack`)
    expect(packed.status()).toBe(200)
    expect((await packed.json()).status).toBe('packed')

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect((await (await request.get(`/api/orders/${id}`)).json()).status).toBe('packed')
    expect((await stock(request)).lamp).toBe(3)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await placed(request, [item('lamp', 1)])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)

    await expectRefused(await request.post(`/api/orders/${id}/pack`), 409)
    expect((await (await request.get(`/api/orders/${id}`)).json()).status).toBe('cancelled')
  })

  test('another customer cannot see or cancel an order', async ({ request, page }) => {
    const { id } = await placed(request, [item('lamp', 1)])

    await expectRefused(await page.request.get(`/api/orders/${id}`), 404)
    await expectRefused(await page.request.post(`/api/orders/${id}/cancel`), 404)
    expect(await orders(page.request)).toEqual([])

    expect((await (await request.get(`/api/orders/${id}`)).json()).status).toBe('received')
    expect((await stock(request)).lamp).toBe(4)
  })

  test('answers 404 for an order that does not exist', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/9999'), 404)
    await expectRefused(await request.post('/api/orders/9999/cancel'), 404)
    await expectRefused(await request.post('/api/orders/9999/pack'), 404)
  })

  test('sets the customer cookie on the first API request and keeps it', async ({ request }) => {
    const first = await request.get('/api/products')
    expect(first.headers()['set-cookie']).toMatch(/^customer=.+HttpOnly/)

    const second = await request.get('/api/products')
    expect(second.headers()['set-cookie']).toBeUndefined()
  })
})

test.describe('page', () => {
  const region = (page) => page.getByRole('region', { name: 'Order' })
  const heading = (page, status) => region(page).getByRole('heading', { name: new RegExp(`^Order \\d+ ${status}$`) })
  const press = (page) => page.getByRole('button', { name: 'Place order' }).click()

  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('places an order and shows the confirmation', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await press(page)

    await expect(region(page).getByRole('heading')).toHaveText('Order 1048 received')
    await expect(region(page).getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(region(page).getByText(/^Placed on \d{1,2} [A-Z][a-z]+$/)).toBeVisible()
    await expect(region(page).getByRole('button', { name: 'Cancel order' })).toBeVisible()
    expect((await stock(page.request)).lamp).toBe(4)
  })

  test('applies the coupon to several products', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByLabel('Glass shade').fill('1')
    await page.getByLabel('Coupon').fill('WELCOME10')
    await press(page)

    await expect(region(page).getByText('Total 53.99', { exact: true })).toBeVisible()
  })

  test('cancels an order and puts the items back', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('2')
    await press(page)
    await region(page).getByRole('button', { name: 'Cancel order' }).click()

    await expect(heading(page, 'cancelled')).toBeVisible()
    await expect(region(page).getByRole('button', { name: 'Cancel order' })).toBeHidden()
    expect(await stock(page.request)).toEqual(FULL_STOCK)
  })

  const refusals = [
    { what: 'an empty order', fields: {}, reason: /at least one/i },
    { what: 'a quantity of 0', fields: { 'Warm bulb': '0' }, reason: /1 to 10/ },
    { what: 'a quantity of 11', fields: { 'Warm bulb': '11' }, reason: /1 to 10/ },
    { what: 'more than the stock', fields: { 'Desk lamp': '6' }, reason: /only 5.*left/i },
    { what: 'an unknown coupon', fields: { 'Desk lamp': '1', Coupon: 'NOPE' }, reason: /coupon/i },
  ]
  for (const { what, fields, reason } of refusals) {
    test(`says why it refuses ${what}`, async ({ page }) => {
      // Wait for the product fields, also when nothing is filled in.
      await expect(page.getByLabel('Desk lamp')).toBeVisible()
      for (const [label, value] of Object.entries(fields)) await page.getByLabel(label).fill(value)
      await press(page)

      await expect(page.getByRole('alert')).toHaveText(reason)
      await expect(region(page)).toBeHidden()
      expect(await stock(page.request)).toEqual(FULL_STOCK)
    })
  }

  test('says why a packed order cannot be cancelled', async ({ page, request }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await press(page)
    await expect(heading(page, 'received')).toBeVisible()

    expect((await request.post('/api/orders/1048/pack')).status()).toBe(200)
    await region(page).getByRole('button', { name: 'Cancel order' }).click()

    await expect(page.getByRole('alert')).toHaveText(/no longer be cancelled/i)
    expect((await stock(page.request)).lamp).toBe(4)
  })

  test('makes one order when the button is double-clicked', async ({ page }) => {
    // Hold the order back so the second click lands while the first is still being sent.
    await page.route('**/api/orders', async (route) => {
      await new Promise((done) => setTimeout(done, 500))
      await route.continue()
    })
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByRole('button', { name: 'Place order' }).dblclick()

    await expect(heading(page, 'received')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled()
    expect(await orders(page.request)).toHaveLength(1)
    expect((await stock(page.request)).lamp).toBe(4)
  })
})

// Istanbul is UTC+3, so its day changes at 21:00 UTC.
const days = [
  { now: '2026-03-05T20:59:59.000Z', zone: 'Pacific/Auckland', day: '5 March' },
  { now: '2026-03-05T21:00:00.000Z', zone: 'America/New_York', day: '6 March' },
]
for (const { now, zone, day } of days) {
  test.describe(`order placed at ${now}, customer in ${zone}`, () => {
    test.use({ now, timezoneId: zone })

    test(`shows the Istanbul day, ${day}`, async ({ page }) => {
      await page.goto('/')
      await page.getByLabel('Desk lamp').fill('1')
      await page.getByRole('button', { name: 'Place order' }).click()

      await expect(page.getByRole('region', { name: 'Order' }).getByText(`Placed on ${day}`, { exact: true })).toBeVisible()
      expect((await orders(page.request))[0].placedAt).toBe(now)
    })
  })
}
```

**For the team**

I haven't run these tests. The expectations come from the rules, and the predictions below come from reading the code.

**One test should fail, because of a bug**

- `shows the Istanbul day, 6 March`: the page formats the date with `timeZone: 'UTC'`, so it will show 5 March. Orders placed between 00:00 and 03:00 Istanbul time show the previous day.
- The fix is `timeZone: 'Europe/Istanbul'` in `app/public/shop.js`.

**A risk the tests don't catch**

- `POST /api/orders/:id/pack` has no check that the caller is the warehouse, and order numbers are sequential.
- Any customer can therefore read another customer's order from the response, and stop them cancelling it by packing it.
- The API table says pack works for every order, but that conflicts with "customers only see their own orders" if customers can call it. I suggest protecting it with warehouse authentication.

**Choices to confirm**

- **Packing a cancelled order:** the rules give no status code. The test expects 409, which is what the app does.
- **Packing twice:** the app answers 200. The rules don't say what should happen, so it isn't tested.
- **Customer cookie:** the rules say it is set on the first request, but the app sets it on the first API request, not when serving `/` or `/shop.js`. The test covers only the API.
- **Fractions on the page:** the browser's own number-field check should block a value like `1.5` before the shop sees it. Fractions are tested through the API only.