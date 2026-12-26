```js
// tests/e2e/shop.spec.js
import { test, expect } from '../shop.js'

const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 }
const item = (sku, qty = 1) => ({ sku, qty })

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

async function expectRefused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.stringMatching(/\S/) })
}

// Page helpers
const region = (page) => page.getByRole('region', { name: 'Order' })
const placeButton = (page) => page.getByRole('button', { name: 'Place order' })
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })

async function fillOrder(page, quantities, coupon) {
  await page.goto('/')
  for (const [name, qty] of Object.entries(quantities)) {
    await page.getByLabel(name).fill(String(qty))
  }
  if (coupon) await page.getByLabel('Coupon').fill(coupon)
}

async function order(page, quantities, coupon) {
  await fillOrder(page, quantities, coupon)
  await placeButton(page).click()
  await expect(region(page).getByRole('heading')).toHaveText('Order 1048 received')
}

test.describe('API: products and placing orders', () => {
  test('lists the products with prices in cents and stock', async ({ request }) => {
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

    test('saves the order as received and returns it', async ({ request }) => {
      const created = await placed(request, [item('lamp', 2), item('bulb', 3)])
      expect(created).toEqual({
        id: 1048,
        status: 'received',
        placedAt: '2026-03-05T10:00:00.000Z',
        items: [item('lamp', 2), item('bulb', 3)],
        subtotal: 9500,
        discount: 0,
        shipping: 0,
        total: 9500,
      })
      const res = await request.get('/api/orders/1048')
      expect(res.status()).toBe(200)
      expect(await res.json()).toEqual(created)
      expect(await orders(request)).toEqual([created])
    })
  })

  test('takes the items out of stock', async ({ request }) => {
    await placed(request, [item('lamp', 2), item('bulb', 3)])
    expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
  })

  test('accepts a quantity of 10 and all that is in stock', async ({ request }) => {
    await placed(request, [item('bulb', 10), item('lamp', 5)])
    expect(await stock(request)).toEqual({ lamp: 0, shade: 8, bulb: 40 })
  })

  test('refuses more than the stock with 409 and takes nothing', async ({ request }) => {
    await expectRefused(await place(request, [item('bulb', 2), item('lamp', 6)]), 409)
    expect(await stock(request)).toEqual(FULL_STOCK)
    expect(await orders(request)).toEqual([])
  })

  const invalid = {
    'no items field': {},
    'an empty list of items': { items: [] },
    'items that are not a list': { items: 'lamp' },
    'an empty item': { items: [null] },
    'an unknown product': { items: [item('sofa')] },
    'a quantity of 0': { items: [item('lamp', 0)] },
    'a negative quantity': { items: [item('lamp', -1)] },
    'a quantity of 11': { items: [item('bulb', 11)] },
    'a fractional quantity': { items: [item('lamp', 1.5)] },
    'a quantity sent as text': { items: [item('lamp', '2')] },
    'a missing quantity': { items: [{ sku: 'lamp' }] },
    'one bad item among good ones': { items: [item('lamp'), item('bulb', 0)] },
    'an unknown coupon': { items: [item('lamp')], coupon: 'WELCOME50' },
  }
  for (const [what, data] of Object.entries(invalid)) {
    test(`refuses ${what} with 400`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(FULL_STOCK)
      expect(await orders(request)).toEqual([])
    })
  }

  test('refuses a body that is not JSON with 400', async ({ request }) => {
    await expectRefused(await request.post('/api/orders', { data: Buffer.from('{oops') }), 400)
    expect(await orders(request)).toEqual([])
  })

  test('gives the last item to only one of two customers ordering together', async ({ page, request }) => {
    await placed(request, [item('lamp', 4)])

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
    { name: 'charges shipping under 50.00', items: [item('lamp')], amounts: [4000, 0, 500, 4500] },
    { name: 'charges shipping at 49.98', items: [item('shade', 2), item('bulb', 2)], amounts: [4998, 0, 500, 5498] },
    { name: 'ships free at exactly 50.00', items: [item('lamp'), item('bulb', 2)], amounts: [5000, 0, 0, 5000] },
    { name: 'takes 10% off and rounds to the cent', items: [item('shade')], coupon: 'WELCOME10', amounts: [1999, 200, 500, 2299] },
    { name: 'judges free shipping after the discount', items: [item('lamp'), item('bulb', 3)], coupon: 'WELCOME10', amounts: [5500, 550, 500, 5450] },
    { name: 'ships free when still over 50.00 after the discount', items: [item('lamp'), item('bulb', 4)], coupon: 'WELCOME10', amounts: [6000, 600, 0, 5400] },
  ]
  for (const { name, items, coupon, amounts } of cases) {
    test(name, async ({ request }) => {
      const [subtotal, discount, shipping, total] = amounts
      expect(await placed(request, items, coupon)).toMatchObject({ subtotal, discount, shipping, total })
    })
  }
})

test.describe('API: after the order', () => {
  test('the warehouse can pack any order', async ({ page, request }) => {
    const { id } = await placed(page.request, [item('lamp')])

    const res = await request.post(`/api/orders/${id}/pack`)

    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'packed' })
    expect(await (await page.request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'packed' })
  })

  test('cancelling a received order puts the items back', async ({ request }) => {
    const { id } = await placed(request, [item('lamp', 2), item('bulb', 3)])

    const res = await request.post(`/api/orders/${id}/cancel`)

    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('a second cancel is refused and adds no stock', async ({ request }) => {
    const { id } = await placed(request, [item('lamp', 2)])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('a packed order cannot be cancelled', async ({ request }) => {
    const { id } = await placed(request, [item('lamp', 2)])
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect((await stock(request)).lamp).toBe(3)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'packed' })
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await placed(request, [item('lamp')])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)

    await expectRefused(await request.post(`/api/orders/${id}/pack`), 409)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'cancelled' })
  })

  test('another customer cannot see or cancel an order', async ({ page, request }) => {
    const { id } = await placed(request, [item('lamp')])
    const stranger = page.request

    await expectRefused(await stranger.get(`/api/orders/${id}`), 404)
    await expectRefused(await stranger.post(`/api/orders/${id}/cancel`), 404)
    expect(await orders(stranger)).toEqual([])

    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'received' })
    expect((await stock(request)).lamp).toBe(4)
  })

  test('an order that does not exist is 404', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/9999'), 404)
    await expectRefused(await request.post('/api/orders/9999/cancel'), 404)
    await expectRefused(await request.post('/api/orders/9999/pack'), 404)
  })

  test('sets a customer cookie once, hidden from scripts', async ({ request }) => {
    const first = await request.get('/api/products')
    expect(first.headers()['set-cookie']).toMatch(/customer=[\w-]+.*HttpOnly/)

    const second = await request.get('/api/products')
    expect(second.headers()['set-cookie']).toBeUndefined()
  })
})

test.describe('Page', () => {
  test('places an order and shows the confirmation', async ({ page }) => {
    await order(page, { 'Desk lamp': 1 })

    await expect(region(page).getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(region(page).getByText(/^Placed on \d{1,2} \w+$/)).toBeVisible()
    await expect(cancelButton(page)).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
    expect(await orders(page.request)).toMatchObject([{ id: 1048, status: 'received', items: [item('lamp')] }])
  })

  test('applies the coupon', async ({ page }) => {
    await order(page, { 'Glass shade': 1 }, 'WELCOME10')
    await expect(region(page).getByText('Total 22.99', { exact: true })).toBeVisible()
  })

  test('cancels an order and puts the items back', async ({ page }) => {
    await order(page, { 'Desk lamp': 2 })

    await cancelButton(page).click()

    await expect(region(page).getByRole('heading')).toHaveText('Order 1048 cancelled')
    await expect(cancelButton(page)).toBeHidden()
    expect(await stock(page.request)).toEqual(FULL_STOCK)
  })

  const refusals = [
    { name: 'too little stock', quantities: { 'Desk lamp': 6 }, status: 409 },
    { name: 'a quantity over 10', quantities: { 'Warm bulb': 11 }, status: 400 },
    { name: 'a quantity of 0', quantities: { 'Warm bulb': 0 }, status: 400 },
    { name: 'no products', quantities: {}, status: 400 },
    { name: 'an unknown coupon', quantities: { 'Desk lamp': 1 }, coupon: 'NOPE', status: 400 },
  ]
  for (const { name, quantities, coupon, status } of refusals) {
    test(`shows why an order with ${name} is refused`, async ({ page }) => {
      await fillOrder(page, quantities, coupon)

      const answered = page.waitForResponse((r) => r.url().endsWith('/api/orders') && r.request().method() === 'POST')
      await placeButton(page).click()
      const res = await answered

      expect(res.status()).toBe(status)
      const { error } = await res.json()
      expect(error).toMatch(/\S/)
      await expect(page.getByRole('alert')).toHaveText(error)
      await expect(region(page)).toBeHidden()
      await expect(placeButton(page)).toBeEnabled()
    })
  }

  test('clears the error after a corrected order', async ({ page }) => {
    await fillOrder(page, { 'Desk lamp': 1 }, 'NOPE')
    await placeButton(page).click()
    await expect(page.getByRole('alert')).not.toBeEmpty()

    await page.getByLabel('Coupon').fill('')
    await placeButton(page).click()

    await expect(region(page)).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('shows why a packed order cannot be cancelled', async ({ page, request }) => {
    await order(page, { 'Desk lamp': 1 })
    expect((await request.post('/api/orders/1048/pack')).status()).toBe(200)

    await cancelButton(page).click()

    await expect(page.getByRole('alert')).not.toBeEmpty()
    await expect(region(page).getByRole('heading')).not.toContainText('cancelled')
    expect((await stock(page.request)).lamp).toBe(4)
  })

  // delay is both how long the button is held and the pause between the clicks.
  for (const { speed, delay } of [{ speed: 'fast', delay: 0 }, { speed: 'leisurely', delay: 100 }]) {
    test(`a ${speed} double-click makes one order`, async ({ page }) => {
      await fillOrder(page, { 'Desk lamp': 1 })

      await placeButton(page).dblclick({ delay })

      await expect(region(page)).toBeVisible()
      await expect(placeButton(page)).toBeEnabled() // no request still in flight
      expect(await orders(page.request)).toHaveLength(1)
      expect((await stock(page.request)).lamp).toBe(4)
    })
  }
})

test.describe('Page: the day is the day in Istanbul', () => {
  test.describe('customer is behind Istanbul', () => {
    test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/Los_Angeles' })

    test('shows 6 March just after midnight in Istanbul', async ({ page }) => {
      await order(page, { 'Desk lamp': 1 })
      await expect(region(page).getByText('Placed on 6 March', { exact: true })).toBeVisible()
    })
  })

  test.describe('customer is ahead of Istanbul', () => {
    test.use({ now: '2026-03-05T20:30:00Z', timezoneId: 'Asia/Tokyo' })

    test('shows 5 March just before midnight in Istanbul', async ({ page }) => {
      await order(page, { 'Desk lamp': 1 })
      await expect(region(page).getByText('Placed on 5 March', { exact: true })).toBeVisible()
    })
  })
})
```

I haven't run these tests. The notes below come from reading the code. Save the file in a subfolder of `tests/`, such as `tests/e2e/shop.spec.js`, so that `../shop.js` resolves.

**Two tests should fail, because the app breaks a rule**

1. **The last item can be sold twice** (`gives the last item to only one of two customers…`). `place()` checks stock, waits in `record()`, and only then subtracts. Two orders can both pass the check, both get 201, and stock goes to -1. A fix is to check and reserve the stock with no `await` in between. With a real database, this needs an atomic conditional update or a transaction.
2. **A slower double-click orders twice** (`a leisurely double-click…`). The button is disabled only until the server answers, about 20 ms here. A second click after that places another order, since the form is still filled in. The fast double-click test should pass, so it alone would hide this. Possible fixes are to clear the form after success or to keep the button disabled until the customer changes something.

The race test depends on both requests arriving within that 20 ms. This is very likely locally, but a pass on a heavily loaded machine doesn't prove the race is gone.

**Worth a decision from the team**

- **Packing has no protection.** Any visitor can call `/api/orders/:id/pack` with a guessable order number, which stops the owner from cancelling. The rules say it works for every order, but not who may call it.
- **The cookie isn't set on the very first request.** `/` and `/shop.js` return before the cookie code, so it is set on the first API call. I saw no effect on customers, and the cookie test only covers the API.
- **Not covered, because the rules don't say:**
  - packing an already packed order (the code allows it)
  - listing the same product twice (the code refuses it)
  - lowercase coupons (refused)
  - half-cent rounding, where rounding the discount and rounding the total can differ by one cent