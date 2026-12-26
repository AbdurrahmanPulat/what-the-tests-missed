```js
import { test, expect } from '../shop.js'

const LAMP = { sku: 'lamp', qty: 1 }

const post = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function placed(api, items = [LAMP], coupon) {
  const res = await post(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stock(api) {
  const products = await (await api.get('/api/products')).json()
  return Object.fromEntries(products.map((p) => [p.sku, p.stock]))
}

const saved = async (api, id) => (await api.get(`/api/orders/${id}`)).json()
const list = async (api) => (await api.get('/api/orders')).json()

async function expectRefused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.stringMatching(/\S/) })
}

const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 }

test.describe('API: products and placing an order', () => {
  test('lists the products with price and stock', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('answers with the order and takes the items from stock', async ({ request }) => {
    const items = [{ sku: 'lamp', qty: 2 }, { sku: 'bulb', qty: 3 }]
    const order = await placed(request, items)

    expect(order).toEqual({
      id: expect.any(Number), status: 'received', placedAt: expect.any(String), items,
      subtotal: 9500, discount: 0, shipping: 0, total: 9500,
    })
    expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
  })

  test('is saved as received, for one order and in the list', async ({ request }) => {
    const order = await placed(request)

    expect(await saved(request, order.id)).toEqual(order)
    expect(await list(request)).toEqual([order])
  })

  test('accepts a quantity of 10', async ({ request }) => {
    await placed(request, [{ sku: 'bulb', qty: 10 }])
    expect((await stock(request)).bulb).toBe(40)
  })

  test('can sell the whole stock', async ({ request }) => {
    await placed(request, [{ sku: 'lamp', qty: 5 }])
    expect((await stock(request)).lamp).toBe(0)
    await expectRefused(await post(request, [LAMP]), 409)
  })

  test('refuses more than the stock and takes nothing, not even the other items', async ({ request }) => {
    await expectRefused(await post(request, [{ sku: 'bulb', qty: 2 }, { sku: 'lamp', qty: 6 }]), 409)

    expect(await stock(request)).toEqual(FULL_STOCK)
    expect(await list(request)).toEqual([])
  })

  const invalid = {
    'no items field': {},
    'an empty list': { items: [] },
    'items that are not a list': { items: 'lamp' },
    'an empty item': { items: [null] },
    'an unknown product': { items: [{ sku: 'sofa', qty: 1 }] },
    'a product listed twice': { items: [LAMP, LAMP] },
    'a missing quantity': { items: [{ sku: 'lamp' }] },
    'quantity 0': { items: [{ sku: 'bulb', qty: 0 }] },
    'a negative quantity': { items: [{ sku: 'bulb', qty: -1 }] },
    'quantity 11': { items: [{ sku: 'bulb', qty: 11 }] },
    'a fractional quantity': { items: [{ sku: 'bulb', qty: 1.5 }] },
    'a quantity as text': { items: [{ sku: 'bulb', qty: '2' }] },
    'one good and one bad item': { items: [LAMP, { sku: 'bulb', qty: 0 }] },
    'an unknown coupon': { items: [LAMP], coupon: 'FREE100' },
  }
  for (const [name, data] of Object.entries(invalid)) {
    test(`refuses ${name} with 400`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400)

      expect(await stock(request)).toEqual(FULL_STOCK)
      expect(await list(request)).toEqual([])
    })
  }

  test('refuses a body that is not JSON with 400', async ({ request }) => {
    await expectRefused(await request.post('/api/orders', { data: '{not json' }), 400)
  })

  test('sells the last item to only one of two customers', async ({ page, request }) => {
    await placed(request, [{ sku: 'lamp', qty: 4 }])

    const answers = await Promise.all([post(request, [LAMP]), post(page.request, [LAMP])])

    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
  })
})

test.describe('API: price', () => {
  const cases = [
    { name: 'charges shipping below 50.00', items: [{ sku: 'bulb', qty: 9 }], price: [4500, 0, 500, 5000] },
    { name: 'ships free at exactly 50.00', items: [{ sku: 'bulb', qty: 10 }], price: [5000, 0, 0, 5000] },
    { name: 'judges free shipping after the discount', items: [{ sku: 'bulb', qty: 10 }], coupon: 'WELCOME10', price: [5000, 500, 500, 5000] },
    { name: 'rounds the discount to the nearest cent and leaves shipping whole', items: [{ sku: 'shade', qty: 1 }], coupon: 'WELCOME10', price: [1999, 200, 500, 2299] },
    { name: 'discounts a mixed order that still ships free', items: [LAMP, { sku: 'shade', qty: 1 }], coupon: 'WELCOME10', price: [5999, 600, 0, 5399] },
  ]
  for (const { name, items, coupon, price: [subtotal, discount, shipping, total] } of cases) {
    test(name, async ({ request }) => {
      expect(await placed(request, items, coupon)).toMatchObject({ subtotal, discount, shipping, total })
    })
  }
})

test.describe('API: after the order', () => {
  test('the warehouse can pack another customer’s order', async ({ page, request }) => {
    const order = await placed(request)

    const res = await page.request.post(`/api/orders/${order.id}/pack`)

    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id: order.id, status: 'packed' })
    expect((await saved(request, order.id)).status).toBe('packed')
  })

  test('cancelling puts the items back in stock', async ({ request }) => {
    const order = await placed(request, [{ sku: 'lamp', qty: 2 }, { sku: 'bulb', qty: 3 }])

    const res = await request.post(`/api/orders/${order.id}/cancel`)

    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id: order.id, status: 'cancelled' })
    expect((await saved(request, order.id)).status).toBe('cancelled')
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('cancelling twice is refused and restocks only once', async ({ request }) => {
    const order = await placed(request)
    expect((await request.post(`/api/orders/${order.id}/cancel`)).status()).toBe(200)

    await expectRefused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect((await stock(request)).lamp).toBe(5)
  })

  test('a packed order cannot be cancelled', async ({ request }) => {
    const order = await placed(request)
    expect((await request.post(`/api/orders/${order.id}/pack`)).status()).toBe(200)

    await expectRefused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect((await saved(request, order.id)).status).toBe('packed')
    expect((await stock(request)).lamp).toBe(4)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const order = await placed(request)
    expect((await request.post(`/api/orders/${order.id}/cancel`)).status()).toBe(200)

    await expectRefused(await request.post(`/api/orders/${order.id}/pack`), 409)
    expect((await saved(request, order.id)).status).toBe('cancelled')
  })

  test('another customer cannot see or cancel an order', async ({ page, request }) => {
    const order = await placed(request)

    await expectRefused(await page.request.get(`/api/orders/${order.id}`), 404)
    await expectRefused(await page.request.post(`/api/orders/${order.id}/cancel`), 404)
    expect(await list(page.request)).toEqual([])
    expect((await stock(request)).lamp).toBe(4)
  })

  test('an order that does not exist is 404', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/9999'), 404)
    await expectRefused(await request.post('/api/orders/9999/cancel'), 404)
    await expectRefused(await request.post('/api/orders/9999/pack'), 404)
  })

  test('the customer cookie is hidden from scripts and the id is never sent back', async ({ request }) => {
    const res = await post(request, [LAMP])
    const cookie = res.headers()['set-cookie']

    expect(cookie).toContain('HttpOnly')
    const id = cookie.match(/customer=([\w-]+)/)[1]
    expect(await res.text()).not.toContain(id)
    expect(await (await request.get('/api/orders')).text()).not.toContain(id)
  })
})

test.describe('page', () => {
  const region = (page) => page.getByRole('region', { name: 'Order' })
  const heading = (page, status) => region(page).getByRole('heading', { name: new RegExp(`^Order \\d+ ${status}$`) })
  const placeButton = (page) => page.getByRole('button', { name: 'Place order' })
  const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })

  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('has a number field per product, a coupon field and no order yet', async ({ page }) => {
    for (const name of ['Desk lamp', 'Glass shade', 'Warm bulb']) {
      await expect(page.getByRole('spinbutton', { name })).toBeVisible()
    }
    await expect(page.getByLabel('Coupon')).toBeVisible()
    await expect(placeButton(page)).toBeEnabled()
    await expect(region(page)).toBeHidden()
  })

  test('places an order and confirms it', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await placeButton(page).click()

    await expect(heading(page, 'received')).toHaveText('Order 1048 received')
    await expect(region(page).getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(region(page).getByText(/^Placed on \d{1,2} \w+$/)).toBeVisible()
    await expect(cancelButton(page)).toBeVisible()
    expect((await stock(page.request)).lamp).toBe(4)
  })

  test('applies the coupon', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByLabel('Coupon').fill('WELCOME10')
    await placeButton(page).click()

    await expect(region(page).getByText('Total 41.00', { exact: true })).toBeVisible()
  })

  test('a double click makes one order', async ({ page }) => {
    let posts = 0
    // Hold the request so that both clicks land while the first is still unanswered.
    await page.route('**/api/orders', async (route) => {
      posts++
      await new Promise((done) => setTimeout(done, 500))
      await route.continue()
    })

    await page.getByLabel('Desk lamp').fill('1')
    await placeButton(page).dblclick()

    await expect(heading(page, 'received')).toBeVisible()
    await expect(placeButton(page)).toBeEnabled()
    expect(posts).toBe(1)
    expect(await list(page.request)).toHaveLength(1)
  })

  const refusals = [
    { name: 'nothing chosen', fields: {}, message: /at least one/i },
    { name: 'too many of one product', fields: { 'Warm bulb': '11' }, message: /1 to 10/ },
    { name: 'more than the stock', fields: { 'Desk lamp': '6' }, message: /Desk lamp/ },
    { name: 'an unknown coupon', fields: { 'Desk lamp': '1', Coupon: 'NOPE' }, message: /coupon/i },
  ]
  for (const { name, fields, message } of refusals) {
    test(`says why an order is refused: ${name}`, async ({ page }) => {
      await expect(page.getByRole('spinbutton')).toHaveCount(3)
      for (const [label, value] of Object.entries(fields)) await page.getByLabel(label).fill(value)
      await placeButton(page).click()

      await expect(page.getByRole('alert')).toHaveText(message)
      await expect(region(page)).toBeHidden()
      await expect(placeButton(page)).toBeEnabled()
    })
  }

  test('clears the error once an order goes through', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('6')
    await placeButton(page).click()
    await expect(page.getByRole('alert')).not.toBeEmpty()

    await page.getByLabel('Desk lamp').fill('1')
    await placeButton(page).click()

    await expect(heading(page, 'received')).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('cancels an order and puts the item back', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await placeButton(page).click()
    await cancelButton(page).click()

    await expect(heading(page, 'cancelled')).toHaveText('Order 1048 cancelled')
    await expect(cancelButton(page)).toBeHidden()
    expect((await stock(page.request)).lamp).toBe(5)
  })

  test('says why an order that is already packed cannot be cancelled', async ({ page, request }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await placeButton(page).click()
    await expect(heading(page, 'received')).toHaveText('Order 1048 received')
    expect((await request.post('/api/orders/1048/pack')).status()).toBe(200)

    await cancelButton(page).click()

    await expect(page.getByRole('alert')).toHaveText(/cancel/i)
  })
})

// The customer is in Honolulu. The confirmation must still show the day in Istanbul.
for (const { now, day } of [
  { now: '2026-03-05T20:59:00Z', day: '5 March' },
  { now: '2026-03-05T21:00:00Z', day: '6 March' },
]) {
  test.describe(`order placed at ${now}`, () => {
    test.use({ now, timezoneId: 'Pacific/Honolulu' })

    test(`is dated ${day}`, async ({ page }) => {
      await page.goto('/')
      await page.getByLabel('Desk lamp').fill('1')
      await page.getByRole('button', { name: 'Place order' }).click()

      await expect(page.getByRole('region', { name: 'Order' }).getByText(`Placed on ${day}`, { exact: true })).toBeVisible()
      expect((await list(page.request))[0].placedAt).toBe(new Date(now).toISOString())
    })
  })
}
```

**Notes for the team**

I haven't run these tests; what follows comes from reading the code. Because of the `'../shop.js'` import, the file belongs in a subfolder of `tests/`, for example `tests/e2e/shop.spec.js`.

**I expect 5 tests to fail because of one bug.** `place()` in `app/server.js` answers `received` but saves the order as `waiting`:

```js
orders.set(order.id, { ...order, status: 'waiting' })
```

As a result, customers can't cancel a new order: they get a 409. The tests that should fail are:

- is saved as received
- cancelling puts the items back in stock
- cancelling twice
- a cancelled order cannot be packed
- cancels an order from the page

Saving the order with its own status (`orders.set(order.id, order)`) should fix all five.

**Problems the tests don't cover**

- **One request can probably stop the server.** For `GET //`, `new URL` throws an error whose `code` is a string. That string is passed to `writeHead`, which throws outside the `try`. You can check it on a local copy with `curl http://127.0.0.1:3000//`. I left it out of the file because the test server runs inside the test worker.
- **Anyone can call `pack`.** The rules say it works for every order, for the warehouse, but nothing checks that the caller is the warehouse. Order numbers are sequential, and the answer contains the whole order. A stranger could read other people's orders and stop them from being cancelled.
- **The cookie is not set on the very first request.** Loading `/` and `/shop.js` sets none; the first API call does. The rules say "on the first request". This is harmless on the current page, but either the rule or the code could be adjusted.

**Questions about the rules**

- Should packing an order that is already packed be allowed? The code answers 200, and I didn't test it.
- The rules give no status code for packing a cancelled order. The test expects 409, as the code does.