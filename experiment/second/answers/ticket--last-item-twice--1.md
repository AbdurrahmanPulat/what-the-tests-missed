Save this as `tests/e2e/shop.spec.js`. It has to sit one folder below `tests/`, so that `'../shop.js'` finds the helper.

```js
import { test, expect } from '../shop.js'

const lamp = (qty) => ({ sku: 'lamp', qty })
const shade = (qty) => ({ sku: 'shade', qty })
const bulb = (qty) => ({ sku: 'bulb', qty })

const place = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function placed(api, items, coupon) {
  const res = await place(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stock(api, sku) {
  const products = await (await api.get('/api/products')).json()
  return products.find((p) => p.sku === sku).stock
}

const orders = async (api) => (await api.get('/api/orders')).json()

async function refused(res, status, message) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: message })
}

test.describe('API: prices', () => {
  const cases = [
    { name: 'shipping is charged below 50.00', items: [lamp(1)], subtotal: 4000, discount: 0, shipping: 500, total: 4500 },
    { name: 'shipping is charged at 49.99', items: [shade(1), bulb(6)], subtotal: 4999, discount: 0, shipping: 500, total: 5499 },
    { name: 'shipping is free at exactly 50.00', items: [lamp(1), bulb(2)], subtotal: 5000, discount: 0, shipping: 0, total: 5000 },
    { name: 'the coupon takes 10% off, rounded to the cent', items: [shade(1)], coupon: 'WELCOME10', subtotal: 1999, discount: 200, shipping: 500, total: 2299 },
    { name: 'free shipping is judged after the discount', items: [lamp(1), bulb(2)], coupon: 'WELCOME10', subtotal: 5000, discount: 500, shipping: 500, total: 5000 },
    { name: 'shipping stays free if the discounted sum is over 50.00', items: [lamp(1), bulb(4)], coupon: 'WELCOME10', subtotal: 6000, discount: 600, shipping: 0, total: 5400 },
  ]
  for (const { name, items, coupon, ...amounts } of cases) {
    test(name, async ({ request }) => {
      expect(await placed(request, items, coupon)).toMatchObject(amounts)
    })
  }

  test('prices sent by the client are ignored', async ({ request }) => {
    const res = await request.post('/api/orders', {
      data: { items: [{ ...lamp(1), price: 1 }], total: 1, discount: 3999, shipping: 0 },
    })
    expect(res.status()).toBe(201)
    expect(await res.json()).toMatchObject({ subtotal: 4000, discount: 0, shipping: 500, total: 4500 })
  })
})

test.describe('API: ordering', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })

  test('an order is recorded and takes stock', async ({ request }) => {
    const order = await placed(request, [lamp(2), bulb(3)])

    expect(order).toMatchObject({
      id: expect.any(Number),
      status: 'received',
      placedAt: '2026-03-05T10:00:00.000Z',
      items: [lamp(2), bulb(3)],
    })
    expect(order).not.toHaveProperty('customer')
    expect(await orders(request)).toEqual([order])
    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toEqual(order)
    expect(await stock(request, 'lamp')).toBe(3)
    expect(await stock(request, 'bulb')).toBe(47)
  })

  const badItems = [
    { name: 'no items', items: [], message: 'Choose at least one product.' },
    { name: 'items that are not a list', items: 'lamp', message: 'Choose at least one product.' },
    { name: 'an unknown product', items: [{ sku: 'sofa', qty: 1 }], message: 'Each item must be a product we sell, listed once.' },
    { name: 'a product listed twice', items: [lamp(1), lamp(1)], message: 'Each item must be a product we sell, listed once.' },
    { name: 'an empty item', items: [null], message: 'Each item must be a product we sell, listed once.' },
    ...[0, -1, 1.5, 11, '2', null].map((qty) => ({
      name: `quantity ${JSON.stringify(qty)}`, items: [bulb(qty)], message: 'Quantities go from 1 to 10.',
    })),
  ]
  for (const { name, items, message } of badItems) {
    test(`refuses ${name}`, async ({ request }) => {
      await refused(await place(request, items), 400, message)
      expect(await orders(request)).toEqual([])
      expect(await stock(request, 'bulb')).toBe(50)
    })
  }

  test('accepts the largest quantity, 10', async ({ request }) => {
    await placed(request, [bulb(10)])
    expect(await stock(request, 'bulb')).toBe(40)
  })

  test('refuses an unknown coupon', async ({ request }) => {
    await refused(await place(request, [lamp(1)], 'WELCOME20'), 400, 'We don’t know this coupon.')
    expect(await stock(request, 'lamp')).toBe(5)
  })

  test('refuses a body that is not JSON', async ({ request }) => {
    const res = await request.post('/api/orders', { data: 'not json' })
    await refused(res, 400, 'The order could not be read.')
  })

  test('takes nothing when one item is out of stock', async ({ request }) => {
    await refused(await place(request, [bulb(2), lamp(6)]), 409, 'Only 5 of Desk lamp left.')
    expect(await stock(request, 'bulb')).toBe(50)
    expect(await stock(request, 'lamp')).toBe(5)
    expect(await orders(request)).toEqual([])
  })

  test('two customers cannot both buy the last lamps', async ({ request, page }) => {
    const responses = await Promise.all([place(request, [lamp(5)]), place(page.request, [lamp(5)])])

    expect(responses.map((r) => r.status()).sort()).toEqual([201, 409])
    expect(await stock(request, 'lamp')).toBe(0)
  })
})

test.describe('API: cancelling and privacy', () => {
  test('cancelling puts the stock back, only once', async ({ request }) => {
    const { id } = await placed(request, [lamp(2)])

    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
    expect(await stock(request, 'lamp')).toBe(5)

    await refused(await request.post(`/api/orders/${id}/cancel`), 409, 'This order can no longer be cancelled.')
    expect(await stock(request, 'lamp')).toBe(5)
  })

  test('a packed order cannot be cancelled', async ({ request }) => {
    const { id } = await placed(request, [lamp(2)])
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)

    await refused(await request.post(`/api/orders/${id}/cancel`), 409, 'This order can no longer be cancelled.')
    expect(await stock(request, 'lamp')).toBe(3)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await placed(request, [lamp(1)])
    await request.post(`/api/orders/${id}/cancel`)

    await refused(await request.post(`/api/orders/${id}/pack`), 409, 'This order was cancelled.')
  })

  test('a customer cannot see or cancel another customer’s order', async ({ request, page }) => {
    const { id } = await placed(request, [lamp(1)])

    expect(await orders(page.request)).toEqual([])
    await refused(await page.request.get(`/api/orders/${id}`), 404, 'There is no such order.')
    await refused(await page.request.post(`/api/orders/${id}/cancel`), 404, 'There is no such order.')
    expect((await orders(request))[0].status).toBe('received')
    expect(await stock(request, 'lamp')).toBe(4)
  })
})

test.describe('page', () => {
  // 01:30 on 6 March in Istanbul, still 5 March in UTC and in New York
  test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' })

  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  const summary = (page) => page.getByRole('region', { name: 'Order' })

  async function order(page, quantities, coupon) {
    for (const [name, qty] of Object.entries(quantities)) await page.getByLabel(name).fill(String(qty))
    if (coupon) await page.getByLabel('Coupon').fill(coupon)
    await page.getByRole('button', { name: 'Place order' }).click()
  }

  test('offers lamps, shades and bulbs', async ({ page }) => {
    for (const name of ['Desk lamp', 'Glass shade', 'Warm bulb']) {
      await expect(page.getByLabel(name)).toBeVisible()
    }
    await expect(summary(page)).toBeHidden()
  })

  test('shows the order number, total and date', async ({ page }) => {
    await order(page, { 'Desk lamp': 1, 'Glass shade': 1, 'Warm bulb': 2 })

    await expect(summary(page).getByRole('heading')).toHaveText(/^Order \d+ received$/)
    const [saved] = await orders(page.request)
    await expect(summary(page).getByRole('heading')).toHaveText(`Order ${saved.id} received`)
    await expect(summary(page).getByText('Total 69.99', { exact: true })).toBeVisible()
    await expect(summary(page).getByText('Placed on 6 March', { exact: true })).toBeVisible()
  })

  test('applies the coupon, ignoring spaces around it', async ({ page }) => {
    await order(page, { 'Desk lamp': 2 }, '  WELCOME10 ')

    await expect(summary(page).getByText('Total 72.00', { exact: true })).toBeVisible()
  })

  test('shows why an order was refused, then clears the message', async ({ page }) => {
    await order(page, { 'Desk lamp': 1 }, 'NOPE')
    await expect(page.getByRole('alert')).toHaveText('We don’t know this coupon.')
    await expect(summary(page)).toBeHidden()

    await page.getByLabel('Coupon').clear()
    await page.getByRole('button', { name: 'Place order' }).click()

    await expect(summary(page).getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('asks for a product when none is chosen', async ({ page }) => {
    await order(page, {})

    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.')
    await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled()
  })

  test('a double click places one order', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByRole('button', { name: 'Place order' }).dblclick()

    await expect(summary(page)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled()
    expect(await orders(page.request)).toHaveLength(1)
  })

  test('cancels an order', async ({ page }) => {
    await order(page, { 'Desk lamp': 2 })
    await summary(page).getByRole('button', { name: 'Cancel order' }).click()

    await expect(summary(page).getByRole('heading')).toHaveText(/^Order \d+ cancelled$/)
    await expect(summary(page).getByRole('button', { name: 'Cancel order' })).toBeHidden()
    expect(await stock(page.request, 'lamp')).toBe(5)
  })

  test('says so when the order was packed before the customer cancelled', async ({ page, request }) => {
    await order(page, { 'Desk lamp': 1 })
    await expect(summary(page)).toBeVisible()
    const [saved] = await orders(page.request)
    expect((await request.post(`/api/orders/${saved.id}/pack`)).status()).toBe(200)

    await summary(page).getByRole('button', { name: 'Cancel order' }).click()

    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.')
    expect((await orders(page.request))[0].status).toBe('packed')
  })
})
```

**I haven't run these tests.** I wrote them from reading the code.

**Expected failure: the shop can oversell.** I expect `two customers cannot both buy the last lamps` to fail. `place()` checks stock, waits for `record()`, and only then subtracts. Two simultaneous orders can both pass the check, leaving stock at -5. One fix is to check and subtract together before any `await`, restoring the stock if saving fails.

**Please confirm these assumptions, which the tests lock in:**
- Free shipping is judged on the amount *after* the discount. The ticket's "free from 50.00" doesn't say.
- The date is the Istanbul date, whatever the customer's time zone.

**Problems I saw that the tests don't check:**
- **Anyone can pack any order.** `/pack` has no staff check and order numbers are sequential. A stranger can block cancellations and read other people's orders from the response. I'd fix this before release. The two "packed" tests and the "cancelled order cannot be packed" test call this endpoint as a stand-in for staff, so they'll need staff credentials once it's protected.
- **A reload loses the order.** The page never loads earlier orders, so the customer can no longer cancel there, even though the order isn't packed. This looks like it falls short of the ticket.
- **Double-clicking "Cancel order"** will likely show "can no longer be cancelled" although the cancellation worked, because the button isn't disabled during the request.
- **Links with a query string break.** `/?utm_source=x` returns "Nothing here." instead of the shop.