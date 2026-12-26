```js
import { test, expect } from '../shop.js'

// `request` is one customer. `other` is a second one (also used as the warehouse).
const shopTest = test.extend({
  other: async ({ playwright, baseURL }, use) => {
    const other = await playwright.request.newContext({ baseURL })
    await use(other)
    await other.dispose()
  },
})

const item = (sku, qty) => ({ sku, qty })
const post = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function placeOk(api, items, coupon) {
  const res = await post(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stockOf(api, sku) {
  const products = await (await api.get('/api/products')).json()
  return products.find((p) => p.sku === sku).stock
}

async function ordersOf(api) {
  return (await api.get('/api/orders')).json()
}

async function expectRefused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.stringMatching(/\S/) })
}

shopTest.describe('API: products and placing an order', () => {
  shopTest('lists the products with prices in cents and stock', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  shopTest('answers with the new order and takes the items from stock', async ({ request }) => {
    const order = await placeOk(request, [item('lamp', 2), item('bulb', 3)])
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
    expect(await stockOf(request, 'lamp')).toBe(3)
    expect(await stockOf(request, 'bulb')).toBe(47)
  })

  shopTest('saves the order as received', async ({ request }) => {
    const { id } = await placeOk(request, [item('lamp', 1)])

    const one = await request.get(`/api/orders/${id}`)
    expect(one.status()).toBe(200)
    expect(await one.json()).toMatchObject({ id, status: 'received' })
    expect(await ordersOf(request)).toEqual([expect.objectContaining({ id, status: 'received' })])
  })

  for (const qty of [1, 10]) {
    shopTest(`accepts a quantity of ${qty}`, async ({ request }) => {
      await placeOk(request, [item('bulb', qty)])
      expect(await stockOf(request, 'bulb')).toBe(50 - qty)
    })
  }

  const invalid = [
    ['no items field', {}],
    ['an empty list', { items: [] }],
    ['items that are not a list', { items: 'lamp' }],
    ['a null item', { items: [null] }],
    ['an unknown product', { items: [item('sofa', 1)] }],
    ['quantity 0', { items: [item('bulb', 0)] }],
    ['quantity -1', { items: [item('bulb', -1)] }],
    ['quantity 11', { items: [item('bulb', 11)] }],
    ['quantity 1.5', { items: [item('bulb', 1.5)] }],
    ['quantity as text', { items: [item('bulb', '2')] }],
    ['no quantity', { items: [{ sku: 'bulb' }] }],
    ['the same product twice', { items: [item('bulb', 1), item('bulb', 1)] }],
    ['one good and one bad item', { items: [item('bulb', 1), item('lamp', 0)] }],
    ['an unknown coupon', { items: [item('bulb', 1)], coupon: 'FREE100' }],
  ]
  for (const [name, data] of invalid) {
    shopTest(`refuses ${name} with 400`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400)
      expect(await stockOf(request, 'bulb')).toBe(50)
      expect(await stockOf(request, 'lamp')).toBe(5)
      expect(await ordersOf(request)).toEqual([])
    })
  }

  shopTest('refuses a body that is not JSON with 400', async ({ request }) => {
    const res = await request.post('/api/orders', {
      headers: { 'content-type': 'application/json' },
      data: Buffer.from('{not json'),
    })
    await expectRefused(res, 400)
  })

  shopTest('refuses more than the stock with 409 and takes nothing', async ({ request }) => {
    await expectRefused(await post(request, [item('bulb', 2), item('lamp', 6)]), 409)
    expect(await stockOf(request, 'bulb')).toBe(50)
    expect(await stockOf(request, 'lamp')).toBe(5)
    expect(await ordersOf(request)).toEqual([])
  })

  shopTest('gives the last item to only one of two simultaneous customers', async ({ request, other }) => {
    await placeOk(request, [item('lamp', 4)])

    const answers = await Promise.all([post(request, [item('lamp', 1)]), post(other, [item('lamp', 1)])])

    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect(await stockOf(request, 'lamp')).toBe(0)
  })
})

shopTest.describe('API: price', () => {
  const cases = [
    { name: 'charges shipping below 50.00', items: [item('lamp', 1)], want: [4000, 0, 500, 4500] },
    { name: 'charges shipping at 49.98', items: [item('shade', 2), item('bulb', 2)], want: [4998, 0, 500, 5498] },
    { name: 'ships free at exactly 50.00', items: [item('bulb', 10)], want: [5000, 0, 0, 5000] },
    { name: 'judges free shipping after the discount', items: [item('bulb', 10)], coupon: 'WELCOME10', want: [5000, 500, 500, 5000] },
    { name: 'does not discount shipping', items: [item('lamp', 1), item('bulb', 3)], coupon: 'WELCOME10', want: [5500, 550, 500, 5450] },
    { name: 'ships free when still over 50.00 after the discount', items: [item('lamp', 1), item('bulb', 4)], coupon: 'WELCOME10', want: [6000, 600, 0, 5400] },
    { name: 'rounds to the nearest cent', items: [item('shade', 1)], coupon: 'WELCOME10', want: [1999, 200, 500, 2299] },
  ]
  for (const { name, items, coupon, want } of cases) {
    shopTest(name, async ({ request }) => {
      const [subtotal, discount, shipping, total] = want
      expect(await placeOk(request, items, coupon)).toMatchObject({ subtotal, discount, shipping, total })
    })
  }
})

shopTest.describe('API: after the order', () => {
  shopTest('cancelling restores stock, and only once', async ({ request }) => {
    const { id } = await placeOk(request, [item('lamp', 2), item('bulb', 3)])

    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
    expect(await stockOf(request, 'lamp')).toBe(5)
    expect(await stockOf(request, 'bulb')).toBe(50)

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stockOf(request, 'lamp')).toBe(5)
    expect(await stockOf(request, 'bulb')).toBe(50)
  })

  shopTest('the warehouse can pack an order, which then cannot be cancelled', async ({ request, other }) => {
    const { id } = await placeOk(request, [item('lamp', 2)])

    const packed = await other.post(`/api/orders/${id}/pack`)
    expect(packed.status()).toBe(200)
    expect(await packed.json()).toMatchObject({ id, status: 'packed' })
    expect(await packed.json()).not.toHaveProperty('customer')

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stockOf(request, 'lamp')).toBe(3)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'packed' })
  })

  shopTest('a cancelled order cannot be packed', async ({ request, other }) => {
    const { id } = await placeOk(request, [item('lamp', 1)])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)

    await expectRefused(await other.post(`/api/orders/${id}/pack`), 409)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'cancelled' })
  })

  shopTest('an order does not exist for another customer', async ({ request, other }) => {
    const { id } = await placeOk(request, [item('lamp', 1)])

    await expectRefused(await other.get(`/api/orders/${id}`), 404)
    await expectRefused(await other.post(`/api/orders/${id}/cancel`), 404)
    expect(await ordersOf(other)).toEqual([])
    expect(await stockOf(request, 'lamp')).toBe(4)
    expect((await ordersOf(request)).map((o) => o.id)).toEqual([id])
  })

  shopTest('answers 404 for an order that was never placed', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/999999'), 404)
    await expectRefused(await request.post('/api/orders/999999/pack'), 404)
    await expectRefused(await request.post('/api/orders/999999/cancel'), 404)
  })
})

shopTest.describe('Page', () => {
  const field = (page, name) => page.getByLabel(name, { exact: true })
  const placeButton = (page) => page.getByRole('button', { name: 'Place order' })
  const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })
  const region = (page) => page.getByRole('region', { name: 'Order' })
  const heading = (page) => region(page).getByRole('heading')

  shopTest.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  shopTest('places an order and shows the confirmation', async ({ page }) => {
    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).click()

    await expect(heading(page)).toHaveText(/^Order \d+ received$/)
    await expect(region(page).getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(cancelButton(page)).toBeVisible()
    expect(await stockOf(page.request, 'lamp')).toBe(4)
  })

  shopTest('applies the coupon', async ({ page }) => {
    await field(page, 'Glass shade').fill('1')
    await field(page, 'Coupon').fill('WELCOME10')
    await placeButton(page).click()

    await expect(region(page).getByText('Total 22.99', { exact: true })).toBeVisible()
  })

  shopTest('makes one order when the button is double-clicked', async ({ page }) => {
    let posts = 0
    let release
    const held = new Promise((resolve) => (release = resolve))
    // Hold the request so that the second click happens while the first is in flight.
    await page.route('**/api/orders', async (route) => {
      if (route.request().method() === 'POST') {
        posts++
        await held
      }
      await route.continue()
    })

    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).dblclick()
    release()

    await expect(heading(page)).toHaveText(/received$/)
    expect(posts).toBe(1)
    expect(await ordersOf(page.request)).toHaveLength(1)
  })

  const refusals = [
    { name: 'too little stock', product: 'Desk lamp', qty: '6', why: /Desk lamp/ },
    { name: 'a quantity over 10', product: 'Warm bulb', qty: '11', why: /1 to 10/ },
    { name: 'an unknown coupon', product: 'Desk lamp', qty: '1', coupon: 'FREE100', why: /coupon/i },
    { name: 'an empty order', why: /at least one/i },
  ]
  for (const { name, product, qty, coupon, why } of refusals) {
    shopTest(`says why it refuses ${name}`, async ({ page }) => {
      await expect(field(page, 'Desk lamp')).toBeVisible()
      if (product) await field(page, product).fill(qty)
      if (coupon) await field(page, 'Coupon').fill(coupon)
      await placeButton(page).click()

      await expect(page.getByRole('alert')).toHaveText(why)
      await expect(region(page)).toBeHidden()
      await expect(placeButton(page)).toBeEnabled()
    })
  }

  shopTest('clears the error once an order succeeds', async ({ page }) => {
    await field(page, 'Desk lamp').fill('6')
    await placeButton(page).click()
    await expect(page.getByRole('alert')).toHaveText(/Desk lamp/)

    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).click()

    await expect(heading(page)).toHaveText(/received$/)
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  shopTest('cancels an order', async ({ page }) => {
    await field(page, 'Desk lamp').fill('2')
    await placeButton(page).click()
    await cancelButton(page).click()

    await expect(heading(page)).toHaveText(/^Order \d+ cancelled$/)
    await expect(cancelButton(page)).toBeHidden()
    expect(await stockOf(page.request, 'lamp')).toBe(5)
  })

  shopTest('says why a packed order cannot be cancelled', async ({ page, request }) => {
    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).click()
    await expect(heading(page)).toHaveText(/received$/)
    const [{ id }] = await ordersOf(page.request)
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)

    await cancelButton(page).click()

    await expect(page.getByRole('alert')).toHaveText(/no longer be cancelled/)
    expect(await stockOf(page.request, 'lamp')).toBe(4)
  })
})

shopTest.describe('Page: the day of the order', () => {
  // 22:30 on 5 March in UTC is already 6 March in Istanbul.
  shopTest.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' })

  shopTest('is the day in Istanbul, wherever the customer is', async ({ page }) => {
    await page.goto('/')
    await page.getByLabel('Desk lamp', { exact: true }).fill('1')
    await page.getByRole('button', { name: 'Place order' }).click()

    await expect(page.getByRole('region', { name: 'Order' }).getByText('Placed on 6 March', { exact: true })).toBeVisible()
  })
})
```

**I haven't run these tests.** I had no way to execute code here, so the results below come from reading the source.

**Bug: customers can't cancel their orders.** In `app/server.js`, `place()` answers `received` but saves the order as `waiting`:

```js
orders.set(order.id, { ...order, status: 'waiting' })
```

`cancel()` only accepts `received`, so every cancel of a new order gets 409. The page still shows "received" with a Cancel button. I expect these four tests to fail for this reason:

- `saves the order as received`
- `cancelling restores stock, and only once`
- `a cancelled order cannot be packed`
- `cancels an order`

The likely fix is `orders.set(order.id, order)`. I left the tests asserting what the rules say.

**Questions the rules don't settle:**

- **Packing twice:** the code allows packing an already packed order. Should it? I didn't test it.
- **Half cents:** a 10% discount on 99.95 is 9.995. The code rounds the discount up, which lowers the total. Rounding the total instead could differ by a cent. I didn't test a half-cent case.
- **Same product listed twice:** the code refuses it with 400, and I test for that, but the rules don't say so. Please add it to `rules.md` if it's intended.
- **Empty coupon:** the API accepts `coupon: ""` as no coupon. I didn't test it.