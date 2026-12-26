Save this in a subfolder of `tests/`, for example `tests/e2e/shop.spec.js`, so that `'../shop.js'` resolves to the helper.

```js
import { test, expect } from '../shop.js'

const item = (sku, qty) => ({ sku, qty })
const postOrder = (request, items, coupon) => request.post('/api/orders', { data: { items, coupon } })

async function placeOrder(request, items, coupon) {
  const res = await postOrder(request, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}
async function getJson(request, path) {
  const res = await request.get(path)
  expect(res.status()).toBe(200)
  return res.json()
}
const stockOf = async (request, sku) => (await getJson(request, '/api/products')).find((p) => p.sku === sku).stock
const ordersOf = (request) => getJson(request, '/api/orders')

async function expectRefused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.stringMatching(/\S/) })
}

async function fillOrder(page, quantities, coupon) {
  await page.goto('/')
  for (const [name, qty] of Object.entries(quantities)) {
    await page.getByRole('spinbutton', { name }).fill(String(qty))
  }
  if (coupon) await page.getByRole('textbox', { name: 'Coupon' }).fill(coupon)
}
const placeButton = (page) => page.getByRole('button', { name: 'Place order' })
const confirmation = (page) => page.getByRole('region', { name: 'Order' })

test.describe('API: products and stock', () => {
  test('lists the products with price in cents and stock', async ({ request }) => {
    expect(await getJson(request, '/api/products')).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('placing an order takes the items out of stock', async ({ request }) => {
    await placeOrder(request, [item('lamp', 2), item('bulb', 10)])
    expect(await stockOf(request, 'lamp')).toBe(3)
    expect(await stockOf(request, 'bulb')).toBe(40)
  })

  test('all of the stock can be ordered, and then no more', async ({ request }) => {
    await placeOrder(request, [item('lamp', 5)])
    await expectRefused(await postOrder(request, [item('lamp', 1)]), 409)
    expect(await stockOf(request, 'lamp')).toBe(0)
  })

  test('an order over stock takes nothing, not even the items that are available', async ({ request }) => {
    await expectRefused(await postOrder(request, [item('bulb', 3), item('lamp', 6)]), 409)
    expect(await stockOf(request, 'bulb')).toBe(50)
    expect(await stockOf(request, 'lamp')).toBe(5)
    expect(await ordersOf(request)).toEqual([])
  })

  test('two customers ordering the last item at once: only one gets it', async ({ request, page }) => {
    await placeOrder(request, [item('lamp', 4)])
    const answers = await Promise.all([
      postOrder(request, [item('lamp', 1)]),
      postOrder(page.request, [item('lamp', 1)]),
    ])
    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect(await stockOf(request, 'lamp')).toBe(0)
  })
})

test.describe('API: invalid orders', () => {
  const invalid = {
    'no items field': {},
    'an empty list': { items: [] },
    'items that are not a list': { items: 'lamp' },
    'an empty item': { items: [null] },
    'an unknown product': { items: [item('sofa', 1)] },
    'a missing quantity': { items: [{ sku: 'lamp' }] },
    'quantity 0': { items: [item('lamp', 0)] },
    'a negative quantity': { items: [item('lamp', -1)] },
    'a fraction': { items: [item('lamp', 1.5)] },
    'quantity 11': { items: [item('bulb', 11)] },
    'a quantity sent as text': { items: [item('lamp', '1')] },
    'one bad item among good ones': { items: [item('lamp', 1), item('bulb', 0)] },
    'an unknown coupon': { items: [item('lamp', 1)], coupon: 'FREE100' },
  }
  for (const [what, data] of Object.entries(invalid)) {
    test(`refuses ${what} with 400`, async ({ request }) => {
      const before = await getJson(request, '/api/products')
      await expectRefused(await request.post('/api/orders', { data }), 400)
      expect(await getJson(request, '/api/products')).toEqual(before)
      expect(await ordersOf(request)).toEqual([])
    })
  }

  test('refuses a body that is not JSON with 400', async ({ request }) => {
    await expectRefused(await request.post('/api/orders', { data: Buffer.from('{not json') }), 400)
  })
})

test.describe('API: price', () => {
  const cases = [
    { what: 'under 50.00 pays shipping', items: [item('bulb', 9)], subtotal: 4500, discount: 0, shipping: 500, total: 5000 },
    { what: 'exactly 50.00 ships free', items: [item('bulb', 10)], subtotal: 5000, discount: 0, shipping: 0, total: 5000 },
    { what: 'the coupon takes 10% off the items, not off shipping', items: [item('lamp', 1)], coupon: 'WELCOME10', subtotal: 4000, discount: 400, shipping: 500, total: 4100 },
    { what: 'free shipping is judged after the discount', items: [item('lamp', 1), item('bulb', 2)], coupon: 'WELCOME10', subtotal: 5000, discount: 500, shipping: 500, total: 5000 },
    { what: '50.00 or more after the discount ships free', items: [item('lamp', 1), item('bulb', 4)], coupon: 'WELCOME10', subtotal: 6000, discount: 600, shipping: 0, total: 5400 },
    { what: 'the discount is rounded to the nearest cent', items: [item('shade', 1)], coupon: 'WELCOME10', subtotal: 1999, discount: 200, shipping: 500, total: 2299 },
  ]
  for (const { what, items, coupon, ...amounts } of cases) {
    test(what, async ({ request }) => {
      expect(await placeOrder(request, items, coupon)).toMatchObject(amounts)
    })
  }
})

test.describe('API: the saved order', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })

  test('is received, can be read back and does not reveal the customer id', async ({ request }) => {
    const order = await placeOrder(request, [item('lamp', 1)])
    expect(order).toEqual({
      id: expect.any(Number),
      status: 'received',
      placedAt: '2026-03-05T10:00:00.000Z',
      items: [item('lamp', 1)],
      subtotal: 4000,
      discount: 0,
      shipping: 500,
      total: 4500,
    })
    expect(await getJson(request, `/api/orders/${order.id}`)).toEqual(order)
    expect(await ordersOf(request)).toEqual([order])
  })
})

test.describe('API: packing and cancelling', () => {
  test('the warehouse can pack any customer’s order', async ({ request, page }) => {
    const { id } = await placeOrder(request, [item('lamp', 1)])
    const res = await page.request.post(`/api/orders/${id}/pack`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'packed' })
    expect((await getJson(request, `/api/orders/${id}`)).status).toBe('packed')
  })

  test('cancelling a received order puts the items back', async ({ request }) => {
    const { id } = await placeOrder(request, [item('lamp', 2), item('bulb', 3)])
    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
    expect(await stockOf(request, 'lamp')).toBe(5)
    expect(await stockOf(request, 'bulb')).toBe(50)
  })

  test('a second cancel is refused and returns no extra stock', async ({ request }) => {
    const { id } = await placeOrder(request, [item('lamp', 2)])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)
    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stockOf(request, 'lamp')).toBe(5)
  })

  test('a packed order cannot be cancelled', async ({ request }) => {
    const { id } = await placeOrder(request, [item('lamp', 2)])
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)
    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect((await getJson(request, `/api/orders/${id}`)).status).toBe('packed')
    expect(await stockOf(request, 'lamp')).toBe(3)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await placeOrder(request, [item('lamp', 1)])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)
    await expectRefused(await request.post(`/api/orders/${id}/pack`), 409)
    expect((await getJson(request, `/api/orders/${id}`)).status).toBe('cancelled')
  })
})

test.describe('API: other customers', () => {
  test('cannot see or cancel an order that is not theirs', async ({ request, page }) => {
    const { id } = await placeOrder(request, [item('lamp', 1)])
    await expectRefused(await page.request.get(`/api/orders/${id}`), 404)
    await expectRefused(await page.request.post(`/api/orders/${id}/cancel`), 404)
    expect(await ordersOf(page.request)).toEqual([])
    expect((await getJson(request, `/api/orders/${id}`)).status).toBe('received')
    expect(await stockOf(request, 'lamp')).toBe(4)
  })

  test('an order that does not exist is 404', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/999999'), 404)
    await expectRefused(await request.post('/api/orders/999999/cancel'), 404)
  })
})

test.describe('Page: ordering', () => {
  test('has a number field per product, a coupon field and a button', async ({ page }) => {
    await page.goto('/')
    for (const name of ['Desk lamp', 'Glass shade', 'Warm bulb']) {
      await expect(page.getByRole('spinbutton', { name })).toBeVisible()
    }
    await expect(page.getByRole('spinbutton')).toHaveCount(3)
    await expect(page.getByRole('textbox', { name: 'Coupon' })).toBeVisible()
    await expect(placeButton(page)).toBeEnabled()
    await expect(confirmation(page)).toBeHidden()
  })

  test('confirms an order and saves it', async ({ page }) => {
    await fillOrder(page, { 'Desk lamp': 1 })
    await placeButton(page).click()

    const heading = confirmation(page).getByRole('heading')
    await expect(heading).toHaveText(/^Order \d+ received$/)
    await expect(confirmation(page).getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(confirmation(page).getByRole('button', { name: 'Cancel order' })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveText('')

    const [saved] = await ordersOf(page.request)
    expect(saved).toMatchObject({ status: 'received', items: [item('lamp', 1)], total: 4500 })
    await expect(heading).toHaveText(`Order ${saved.id} received`)
  })

  test('applies the coupon to the total', async ({ page }) => {
    await fillOrder(page, { 'Desk lamp': 1 }, 'WELCOME10')
    await placeButton(page).click()
    await expect(confirmation(page).getByText('Total 41.00', { exact: true })).toBeVisible()
  })

  test('a double-click makes one order', async ({ page }) => {
    let posts = 0
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/orders') posts++
    })
    await fillOrder(page, { 'Desk lamp': 1 })
    await placeButton(page).dblclick()

    await expect(confirmation(page).getByRole('heading')).toHaveText(/received$/)
    await expect(placeButton(page)).toBeEnabled()
    expect(posts).toBe(1)
    expect(await ordersOf(page.request)).toHaveLength(1)
    expect(await stockOf(page.request, 'lamp')).toBe(4)
  })
})

test.describe('Page: refusals', () => {
  const refusals = [
    { what: 'too little stock', quantities: { 'Desk lamp': 6 }, reason: /5 of Desk lamp/i },
    { what: 'an unknown coupon', quantities: { 'Desk lamp': 1 }, coupon: 'NOPE', reason: /coupon/i },
    { what: 'a quantity over 10', quantities: { 'Warm bulb': 11 }, reason: /1 to 10/ },
    { what: 'nothing chosen', quantities: {}, reason: /at least one/i },
  ]
  for (const { what, quantities, coupon, reason } of refusals) {
    test(`says why: ${what}`, async ({ page }) => {
      await fillOrder(page, quantities, coupon)
      await expect(page.getByRole('spinbutton')).toHaveCount(3)
      await placeButton(page).click()
      await expect(page.getByRole('alert')).toHaveText(reason)
      await expect(confirmation(page)).toBeHidden()
      await expect(placeButton(page)).toBeEnabled()
      expect(await ordersOf(page.request)).toEqual([])
    })
  }

  test('the error goes away once the order is corrected', async ({ page }) => {
    await fillOrder(page, { 'Desk lamp': 6 })
    await placeButton(page).click()
    await expect(page.getByRole('alert')).toHaveText(/Desk lamp/)

    await page.getByRole('spinbutton', { name: 'Desk lamp' }).fill('5')
    await placeButton(page).click()
    await expect(confirmation(page).getByRole('heading')).toHaveText(/received$/)
    await expect(page.getByRole('alert')).toHaveText('')
  })
})

test.describe('Page: cancelling', () => {
  test('cancels the order and puts the items back', async ({ page }) => {
    await fillOrder(page, { 'Desk lamp': 2 })
    await placeButton(page).click()
    const cancel = confirmation(page).getByRole('button', { name: 'Cancel order' })
    await cancel.click()

    await expect(confirmation(page).getByRole('heading')).toHaveText(/^Order \d+ cancelled$/)
    await expect(cancel).toBeHidden()
    expect(await stockOf(page.request, 'lamp')).toBe(5)
  })

  test('says why when the warehouse has already packed it', async ({ page, request }) => {
    await fillOrder(page, { 'Desk lamp': 1 })
    await placeButton(page).click()
    await expect(confirmation(page).getByRole('heading')).toHaveText(/received$/)

    const [{ id }] = await ordersOf(page.request)
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)
    await confirmation(page).getByRole('button', { name: 'Cancel order' }).click()

    await expect(page.getByRole('alert')).toHaveText(/no longer be cancelled/i)
    expect((await getJson(page.request, `/api/orders/${id}`)).status).toBe('packed')
    expect(await stockOf(page.request, 'lamp')).toBe(4)
  })
})

// Instants where the customer's calendar day differs from the day in Istanbul.
for (const { timezoneId, now } of [
  { timezoneId: 'America/New_York', now: '2026-03-04T21:30:00Z' }, // there: 4 March
  { timezoneId: 'Asia/Tokyo', now: '2026-03-05T20:30:00Z' }, // there: 6 March
]) {
  test.describe(`Page: the order day for a customer in ${timezoneId}`, () => {
    test.use({ timezoneId, now })

    test('is the day in Istanbul', async ({ page }) => {
      await fillOrder(page, { 'Desk lamp': 1 })
      await placeButton(page).click()
      await expect(confirmation(page).getByText('Placed on 5 March', { exact: true })).toBeVisible()
    })
  })
}
```

**For the team**

I haven't run these tests. What follows comes from reading the code against `docs/rules.md`.

- **One test should fail: "the discount is rounded to the nearest cent".** `price()` in `app/server.js` uses `Math.floor`, so 10% of 19.99 becomes 1.99 instead of 2.00, and the customer pays 23.00 instead of 22.99. `Math.round` would fix this case. The rules don't say which way an exact half cent goes, so no test covers that.
- **Anyone can pack any order.** `/pack` has no check that the caller is the warehouse, and order numbers are sequential. A stranger can therefore block another customer's cancellation and read the order in the response. The rules say it "works for every order", so the tests accept this, but it needs a decision on warehouse authentication.
- **The cookie isn't set on the very first request.** `/` and `/shop.js` are served without it, and it arrives with the first API call. The rules say "first request". I saw no effect on customers and wrote no test for it.
- **Double-clicking "Cancel order" can show an error after a successful cancel.** The button isn't disabled while the request is running, so a second request can get a 409. The double-click rule only mentions "Place order", so this isn't tested.