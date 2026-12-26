```js
import { test, expect } from '../shop.js'

// ---------- helpers ----------

const order = (api, items, coupon) =>
  api.post('/api/orders', {
    data: { items: Object.entries(items).map(([sku, qty]) => ({ sku, qty })), coupon },
  })

async function placed(api, items, coupon) {
  const res = await order(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stock(api) {
  const products = await (await api.get('/api/products')).json()
  return Object.fromEntries(products.map((p) => [p.sku, p.stock]))
}

const myOrders = async (api) => (await api.get('/api/orders')).json()

async function refused(res, status, message) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: message })
}

const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 }

// ---------- API ----------

test.describe('API: products and prices', () => {
  test('lists the products with price in cents and stock', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  const cases = [
    { title: 'below 50.00 pays shipping', items: { lamp: 1 }, amounts: { subtotal: 4000, discount: 0, shipping: 500, total: 4500 } },
    { title: '49.99 pays shipping', items: { shade: 1, bulb: 6 }, amounts: { subtotal: 4999, discount: 0, shipping: 500, total: 5499 } },
    { title: 'exactly 50.00 ships free', items: { lamp: 1, bulb: 2 }, amounts: { subtotal: 5000, discount: 0, shipping: 0, total: 5000 } },
    { title: 'coupon takes 10%, rounded to the cent', items: { lamp: 1, shade: 1 }, coupon: 'WELCOME10', amounts: { subtotal: 5999, discount: 600, shipping: 0, total: 5399 } },
    // Current rule: free shipping is judged after the discount. The ticket does not say; see the notes.
    { title: 'coupon can take an order below free shipping', items: { lamp: 1, bulb: 2 }, coupon: 'WELCOME10', amounts: { subtotal: 5000, discount: 500, shipping: 500, total: 5000 } },
  ]
  for (const { title, items, coupon, amounts } of cases) {
    test(title, async ({ request }) => {
      expect(await placed(request, items, coupon)).toMatchObject(amounts)
    })
  }

  test('ignores prices and totals sent by the client', async ({ request }) => {
    const res = await request.post('/api/orders', {
      data: { items: [{ sku: 'lamp', qty: 1, price: 1 }], total: 1, discount: 3999 },
    })
    expect(res.status()).toBe(201)
    expect(await res.json()).toMatchObject({ discount: 0, total: 4500 })
  })
})

test.describe('API: placing orders', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })

  test('returns and stores the order, and takes the stock', async ({ request }) => {
    const created = await placed(request, { lamp: 2, bulb: 3 })

    expect(created).toEqual({
      id: expect.any(Number),
      status: 'received',
      placedAt: '2026-03-05T10:00:00.000Z',
      items: [{ sku: 'lamp', qty: 2 }, { sku: 'bulb', qty: 3 }],
      subtotal: 9500,
      discount: 0,
      shipping: 0,
      total: 9500,
    })
    expect(await (await request.get(`/api/orders/${created.id}`)).json()).toEqual(created)
    expect(await myOrders(request)).toEqual([created])
    expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
  })

  test('gives each order its own number', async ({ request }) => {
    const first = await placed(request, { bulb: 1 })
    const second = await placed(request, { bulb: 1 })
    expect(second.id).not.toBe(first.id)
  })

  test('accepts the maximum quantity of 10', async ({ request }) => {
    await placed(request, { bulb: 10 })
  })

  for (const qty of [0, -1, 11, 1.5, '2', null]) {
    test(`refuses quantity ${JSON.stringify(qty)}`, async ({ request }) => {
      await refused(await order(request, { bulb: qty }), 400, 'Quantities go from 1 to 10.')
      expect(await stock(request)).toEqual(FULL_STOCK)
    })
  }

  for (const data of [{}, { items: [] }, { items: 'lamp' }]) {
    test(`refuses an order without a list of items: ${JSON.stringify(data)}`, async ({ request }) => {
      await refused(await request.post('/api/orders', { data }), 400, 'Choose at least one product.')
    })
  }

  for (const items of [[null], [{ sku: 'sofa', qty: 1 }], [{ sku: 'bulb', qty: 1 }, { sku: 'bulb', qty: 1 }]]) {
    test(`refuses items ${JSON.stringify(items)}`, async ({ request }) => {
      const res = await request.post('/api/orders', { data: { items } })
      await refused(res, 400, 'Each item must be a product we sell, listed once.')
      expect(await stock(request)).toEqual(FULL_STOCK)
    })
  }

  test('refuses a body that is not JSON', async ({ request }) => {
    const res = await request.post('/api/orders', { data: Buffer.from('not json') })
    await refused(res, 400, 'The order could not be read.')
  })

  test('refuses an unknown coupon and places nothing', async ({ request }) => {
    await refused(await order(request, { lamp: 1 }, 'WELCOME20'), 400, 'We don’t know this coupon.')
    expect(await myOrders(request)).toEqual([])
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('refuses more than is in stock, without taking any of the other items', async ({ request }) => {
    await refused(await order(request, { shade: 1, lamp: 6 }), 409, 'Only 5 of Desk lamp left.')
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('does not oversell when two orders arrive at once', async ({ request, page }) => {
    const responses = await Promise.all([order(request, { lamp: 3 }), order(page.request, { lamp: 3 })])

    expect(responses.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(2)
  })
})

test.describe('API: cancelling and packing', () => {
  test('cancels a received order, once', async ({ request }) => {
    const { id } = await placed(request, { lamp: 1 })

    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
    await refused(await request.post(`/api/orders/${id}/cancel`), 409, 'This order can no longer be cancelled.')
  })

  test('puts the stock back when an order is cancelled', async ({ request }) => {
    const { id } = await placed(request, { lamp: 5 })
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)

    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('cannot cancel a packed order', async ({ request }) => {
    const { id } = await placed(request, { lamp: 1 })
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)

    await refused(await request.post(`/api/orders/${id}/cancel`), 409, 'This order can no longer be cancelled.')
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'packed' })
  })

  test('cannot pack a cancelled order', async ({ request }) => {
    const { id } = await placed(request, { lamp: 1 })
    await request.post(`/api/orders/${id}/cancel`)

    await refused(await request.post(`/api/orders/${id}/pack`), 409, 'This order was cancelled.')
  })

  test('answers 404 for an order that does not exist', async ({ request }) => {
    await refused(await request.get('/api/orders/999999'), 404, 'There is no such order.')
    await refused(await request.post('/api/orders/999999/cancel'), 404, 'There is no such order.')
    await refused(await request.post('/api/orders/999999/pack'), 404, 'There is no such order.')
  })
})

test.describe('API: other customers', () => {
  // `request` owns the order; `page.request` is somebody else.
  test('cannot see or cancel your order', async ({ request, page }) => {
    const { id } = await placed(request, { lamp: 1 })

    await refused(await page.request.get(`/api/orders/${id}`), 404, 'There is no such order.')
    await refused(await page.request.post(`/api/orders/${id}/cancel`), 404, 'There is no such order.')
    expect(await myOrders(page.request)).toEqual([])
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'received' })
  })

  test('cannot pack your order', async ({ request, page }) => {
    const { id } = await placed(request, { lamp: 1 })

    const res = await page.request.post(`/api/orders/${id}/pack`)

    expect.soft(res.ok()).toBe(false)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'received' })
  })
})

// ---------- page ----------

const panel = (page) => page.getByRole('region', { name: 'Order' })
const placeButton = (page) => page.getByRole('button', { name: 'Place order' })
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })

async function orderOnPage(page, quantities, coupon) {
  await page.goto('/')
  for (const [name, qty] of Object.entries(quantities)) await page.getByLabel(name).fill(String(qty))
  if (coupon) await page.getByLabel('Coupon').fill(coupon)
  await placeButton(page).click()
}

test.describe('page: ordering', () => {
  // 22:30 UTC is already the next day in Istanbul, whatever the browser's own zone is.
  test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' })

  test('shows the order number, total and date', async ({ page }) => {
    await page.goto('/')
    await expect(panel(page)).toBeHidden()

    await orderOnPage(page, { 'Desk lamp': 1, 'Glass shade': 1 }, '  WELCOME10  ')

    await expect(panel(page)).toBeVisible()
    const [saved] = await myOrders(page.request)
    await expect(panel(page).getByRole('heading')).toHaveText(`Order ${saved.id} received`)
    await expect(panel(page)).toContainText('Total 53.99')
    await expect(panel(page)).toContainText('Placed on 6 March')
    await expect(cancelButton(page)).toBeVisible()
  })

  test('can order all three products at once', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1, 'Glass shade': 1, 'Warm bulb': 2 })

    await expect(panel(page)).toContainText('Total 69.99')
    expect(await stock(page.request)).toEqual({ lamp: 4, shade: 7, bulb: 48 })
  })

  test('places one order on a double click', async ({ page }) => {
    await page.goto('/')
    await page.getByLabel('Desk lamp').fill('1')
    await placeButton(page).dblclick()

    await expect(panel(page)).toBeVisible()
    await expect(placeButton(page)).toBeEnabled()
    expect(await myOrders(page.request)).toHaveLength(1)
  })
})

test.describe('page: errors', () => {
  const cases = [
    { title: 'nothing chosen', quantities: {}, message: 'Choose at least one product.' },
    { title: 'quantity zero', quantities: { 'Desk lamp': 0 }, message: 'Quantities go from 1 to 10.' },
    { title: 'too many', quantities: { 'Warm bulb': 11 }, message: 'Quantities go from 1 to 10.' },
    { title: 'not enough stock', quantities: { 'Desk lamp': 6 }, message: 'Only 5 of Desk lamp left.' },
    { title: 'unknown coupon', quantities: { 'Desk lamp': 1 }, coupon: 'NOPE', message: 'We don’t know this coupon.' },
  ]
  for (const { title, quantities, coupon, message } of cases) {
    test(`explains: ${title}`, async ({ page }) => {
      await orderOnPage(page, quantities, coupon)

      await expect(page.getByRole('alert')).toHaveText(message)
      await expect(panel(page)).toBeHidden()
      await expect(placeButton(page)).toBeEnabled()
    })
  }

  test('clears the error once the order is corrected', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 6 })
    await expect(page.getByRole('alert')).toHaveText('Only 5 of Desk lamp left.')

    await page.getByLabel('Desk lamp').fill('5')
    await placeButton(page).click()

    await expect(panel(page)).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })
})

test.describe('page: cancelling', () => {
  test('cancels the order', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1 })
    await cancelButton(page).click()

    await expect(panel(page).getByRole('heading')).toHaveText(/^Order \d+ cancelled$/)
    await expect(cancelButton(page)).toBeHidden()
  })

  test('explains that an order packed in the meantime cannot be cancelled', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1 })
    await expect(panel(page)).toBeVisible()
    const [saved] = await myOrders(page.request)
    expect((await page.request.post(`/api/orders/${saved.id}/pack`)).ok()).toBe(true)

    await cancelButton(page).click()

    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.')
    expect(await myOrders(page.request)).toMatchObject([{ status: 'packed' }])
  })
})
```

I haven't run these tests; I wrote them from the source. From reading the code, I expect two to fail, and I left them failing because they point to real problems:

1. **`puts the stock back when an order is cancelled`:** `cancel()` changes the status but never returns the items to stock. Cancelled orders can make products look sold out.
2. **`cannot pack your order`:** `/pack` has no ownership or staff check. Any visitor can pack anyone's order and stop them cancelling it, and order numbers are sequential, so they are easy to guess. I've assumed packing is meant for staff only. If staff authentication is added, the other tests that call `/pack` will need to use it.

**Decisions for the team**
- **Free shipping with a coupon:** the code applies the 50.00 threshold after the discount, so a 50.00 basket with `WELCOME10` pays shipping. The ticket doesn't say which is right. The test records the current behavior.
- **Date:** I've assumed the shop's date should always be Istanbul's, as the page code does. The year isn't shown.
- **Coupon case:** `welcome10` is rejected. I haven't tested this either way.

**Gaps in the page**
- **After a reload:** the order panel disappears and the page never loads past orders. The customer can no longer cancel from the page, even though the order isn't packed. This looks like it misses the ticket's cancel requirement, but there's no defined design to test against.
- **After a refused cancel:** the error appears, but the panel still says "received" and keeps the Cancel button.