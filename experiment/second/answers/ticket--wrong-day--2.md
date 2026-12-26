```js
import { test, expect } from '../shop.js'

const LAMP_AND_BULBS = [{ sku: 'lamp', qty: 1 }, { sku: 'bulb', qty: 2 }] // exactly 50.00

const order = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function placed(api, items = [{ sku: 'lamp', qty: 1 }], coupon) {
  const res = await order(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stockOf(api, sku) {
  const products = await (await api.get('/api/products')).json()
  return products.find((p) => p.sku === sku).stock
}

const ordersOf = async (api) => (await api.get('/api/orders')).json()

async function orderInPage(page, quantities, coupon) {
  await page.goto('/')
  for (const [name, qty] of Object.entries(quantities)) await page.getByLabel(name).fill(String(qty))
  if (coupon) await page.getByLabel('Coupon').fill(coupon)
  await page.getByRole('button', { name: 'Place order' }).click()
}

const box = (page) => page.getByRole('region', { name: 'Order' })
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })

test.describe('through the page', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })

  test('shows the order number, total and date after ordering', async ({ page }) => {
    await orderInPage(page, { 'Desk lamp': 1, 'Glass shade': 1, 'Warm bulb': 1 })

    await expect(box(page)).toBeVisible()
    const [saved] = await ordersOf(page.request)
    await expect(box(page).getByRole('heading')).toHaveText(`Order ${saved.id} received`)
    await expect(box(page)).toContainText('Total 64.99')
    await expect(box(page)).toContainText('Placed on 5 March')
    expect(saved.items).toEqual([{ sku: 'lamp', qty: 1 }, { sku: 'shade', qty: 1 }, { sku: 'bulb', qty: 1 }])
  })

  test('applies the coupon, ignoring surrounding spaces', async ({ page }) => {
    await orderInPage(page, { 'Glass shade': 1 }, '  WELCOME10 ')

    await expect(box(page)).toContainText('Total 22.99')
  })

  test('explains a refused coupon and lets the customer try again', async ({ page }) => {
    await orderInPage(page, { 'Desk lamp': 1 }, 'SAVE50')

    await expect(page.getByRole('alert')).toHaveText('We don’t know this coupon.')
    await expect(box(page)).toBeHidden()
    expect(await ordersOf(page.request)).toEqual([])

    await page.getByLabel('Coupon').fill('WELCOME10')
    await page.getByRole('button', { name: 'Place order' }).click()

    await expect(box(page)).toContainText('Total 41.00')
    await expect(page.getByRole('alert')).toHaveText('')
  })

  test('asks for a product when nothing is chosen', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByLabel('Desk lamp')).toBeVisible()
    await page.getByRole('button', { name: 'Place order' }).click()

    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.')
    await expect(box(page)).toBeHidden()
  })

  test('says how many are left when stock is short', async ({ page }) => {
    await orderInPage(page, { 'Desk lamp': 6 })

    await expect(page.getByRole('alert')).toHaveText('Only 5 of Desk lamp left.')
    await expect(box(page)).toBeHidden()
  })

  test('places one order on a double click', async ({ page }) => {
    await page.goto('/')
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByRole('button', { name: 'Place order' }).dblclick()

    await expect(box(page)).toBeVisible()
    expect(await ordersOf(page.request)).toHaveLength(1)
  })

  test('cancels an order', async ({ page }) => {
    await orderInPage(page, { 'Desk lamp': 2 })
    await cancelButton(page).click()

    await expect(box(page).getByRole('heading')).toContainText('cancelled')
    await expect(cancelButton(page)).toBeHidden()
    expect(await stockOf(page.request, 'lamp')).toBe(5)
  })

  test('refuses to cancel an order packed in the meantime', async ({ page }) => {
    await orderInPage(page, { 'Desk lamp': 1 })
    await expect(box(page)).toBeVisible()
    const [saved] = await ordersOf(page.request)
    expect((await page.request.post(`/api/orders/${saved.id}/pack`)).ok()).toBe(true)

    await cancelButton(page).click()

    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.')
    expect((await ordersOf(page.request))[0].status).toBe('packed')
  })

  test('can still cancel after reloading the page', async ({ page }) => {
    await orderInPage(page, { 'Desk lamp': 1 })
    await expect(box(page)).toBeVisible()

    await page.reload()

    await expect(cancelButton(page)).toBeVisible()
  })
})

test.describe('through the API: prices', () => {
  const cases = [
    { name: 'charges shipping just under 50.00', items: [{ sku: 'shade', qty: 2 }, { sku: 'bulb', qty: 2 }], amounts: { subtotal: 4998, discount: 0, shipping: 500, total: 5498 } },
    { name: 'ships free at exactly 50.00', items: LAMP_AND_BULBS, amounts: { subtotal: 5000, discount: 0, shipping: 0, total: 5000 } },
    { name: 'rounds the discount to a whole cent', items: [{ sku: 'shade', qty: 1 }], coupon: 'WELCOME10', amounts: { subtotal: 1999, discount: 200, shipping: 500, total: 2299 } },
    // The ticket does not say whether 50.00 is counted before or after the discount. This follows the code: after.
    { name: 'charges shipping when the discount takes the order under 50.00', items: LAMP_AND_BULBS, coupon: 'WELCOME10', amounts: { subtotal: 5000, discount: 500, shipping: 500, total: 5000 } },
    { name: 'ships free when still over 50.00 after the discount', items: [{ sku: 'lamp', qty: 1 }, { sku: 'shade', qty: 1 }], coupon: 'WELCOME10', amounts: { subtotal: 5999, discount: 600, shipping: 0, total: 5399 } },
  ]
  for (const { name, items, coupon, amounts } of cases) {
    test(name, async ({ request }) => {
      expect(await placed(request, items, coupon)).toMatchObject(amounts)
    })
  }
})

test.describe('through the API: ordering', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })

  test('lists the products', async ({ request }) => {
    const res = await request.get('/api/products')

    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('saves the order, takes the stock and keeps the customer id private', async ({ request }) => {
    const created = await placed(request, [{ sku: 'lamp', qty: 2 }])

    expect(created).toMatchObject({ status: 'received', placedAt: '2026-03-05T10:00:00.000Z', items: [{ sku: 'lamp', qty: 2 }] })
    expect(created).not.toHaveProperty('customer')
    expect(await ordersOf(request)).toEqual([created])
    expect(await (await request.get(`/api/orders/${created.id}`)).json()).toEqual(created)
    expect(await stockOf(request, 'lamp')).toBe(3)
  })

  test('gives each order its own number', async ({ request }) => {
    const first = await placed(request)
    const second = await placed(request)

    expect(second.id).not.toBe(first.id)
  })

  test('accepts a quantity of 10', async ({ request }) => {
    await placed(request, [{ sku: 'bulb', qty: 10 }])
  })

  const invalid = {
    'no items field': {},
    'an empty list': { items: [] },
    'an unknown product': { items: [{ sku: 'sofa', qty: 1 }] },
    'a null item': { items: [null] },
    'a product listed twice': { items: [{ sku: 'bulb', qty: 1 }, { sku: 'bulb', qty: 1 }] },
    'quantity 0': { items: [{ sku: 'bulb', qty: 0 }] },
    'quantity -1': { items: [{ sku: 'bulb', qty: -1 }] },
    'quantity 11': { items: [{ sku: 'bulb', qty: 11 }] },
    'quantity 1.5': { items: [{ sku: 'bulb', qty: 1.5 }] },
    'a quantity as text': { items: [{ sku: 'bulb', qty: '2' }] },
    'an unknown coupon': { items: [{ sku: 'bulb', qty: 1 }], coupon: 'SAVE50' },
  }
  for (const [name, data] of Object.entries(invalid)) {
    test(`refuses ${name}`, async ({ request }) => {
      const res = await request.post('/api/orders', { data })

      expect(res.status()).toBe(400)
      expect(await res.json()).toEqual({ error: expect.any(String) })
      expect(await ordersOf(request)).toEqual([])
      expect(await stockOf(request, 'bulb')).toBe(50)
    })
  }

  test('refuses a body that is not JSON', async ({ request }) => {
    const res = await request.post('/api/orders', { data: Buffer.from('{oops'), headers: { 'content-type': 'application/json' } })

    expect(res.status()).toBe(400)
    expect(await res.json()).toEqual({ error: 'The order could not be read.' })
  })

  test('takes no stock at all when one item is short', async ({ request }) => {
    const res = await order(request, [{ sku: 'bulb', qty: 2 }, { sku: 'lamp', qty: 6 }])

    expect(res.status()).toBe(409)
    expect(await stockOf(request, 'bulb')).toBe(50)
    expect(await stockOf(request, 'lamp')).toBe(5)
  })

  test('does not oversell when two customers order at once', async ({ page, request }) => {
    const items = [{ sku: 'lamp', qty: 3 }]
    const responses = await Promise.all([order(request, items), order(page.request, items)])

    expect(responses.map((r) => r.status()).sort()).toEqual([201, 409])
    expect(await stockOf(request, 'lamp')).toBe(2)
  })
})

test.describe('through the API: cancelling and packing', () => {
  test('cancels once and returns the stock once', async ({ request }) => {
    const { id } = await placed(request, [{ sku: 'lamp', qty: 2 }])

    const first = await request.post(`/api/orders/${id}/cancel`)
    expect(first.status()).toBe(200)
    expect((await first.json()).status).toBe('cancelled')
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(409)
    expect(await stockOf(request, 'lamp')).toBe(5)
  })

  test('cannot cancel a packed order', async ({ request }) => {
    const { id } = await placed(request)
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)

    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(409)
    expect((await ordersOf(request))[0].status).toBe('packed')
    expect(await stockOf(request, 'lamp')).toBe(4)
  })

  test('cannot pack a cancelled order', async ({ request }) => {
    const { id } = await placed(request)
    await request.post(`/api/orders/${id}/cancel`)

    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(409)
  })

  test('hides an order from other customers and stops them cancelling it', async ({ page, request }) => {
    const { id } = await placed(page.request)

    expect((await request.get(`/api/orders/${id}`)).status()).toBe(404)
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(404)
    expect(await ordersOf(request)).toEqual([])
    expect((await ordersOf(page.request))[0].status).toBe('received')
  })

  test('does not let another customer pack an order', async ({ page, request }) => {
    const { id } = await placed(page.request)

    const res = await request.post(`/api/orders/${id}/pack`)

    expect([401, 403, 404]).toContain(res.status())
    expect((await ordersOf(page.request))[0].status).toBe('received')
  })

  test('answers 404 for an order that does not exist', async ({ request }) => {
    expect((await request.get('/api/orders/999999')).status()).toBe(404)
    expect((await request.post('/api/orders/999999/cancel')).status()).toBe(404)
  })
})

test('survives a malformed address', async ({ request, baseURL }) => {
  const res = await request.get(`${baseURL}//`, { timeout: 2000 })

  expect(res.status()).toBe(404)
})
```

I haven't run these tests; the results below come from reading the code.

**I expect three tests to fail, each because of a problem in the app:**

1. **`does not let another customer pack an order`:** `/pack` has no permission check, and order numbers are sequential. Anyone can pack someone else's order, which blocks its cancellation, and the response shows them its contents. I'd fix this first, along with number 3.
2. **`can still cancel after reloading the page`:** the page only remembers the order in memory. After a reload, the customer can't cancel through the page, although the order isn't packed. I read the ticket as requiring this.
3. **`survives a malformed address`:** `GET //` makes `new URL` throw. The error handler then uses the text `ERR_INVALID_URL` as the HTTP status, which throws again, unhandled. Run as `server.js` with Node's default settings, this would stop the whole shop, and its in-memory orders would be lost.

**Questions for the team:**

- **Free shipping:** is the 50.00 counted before or after the discount? The code uses the amount after, so a 50.00 basket with `WELCOME10` pays shipping. The test follows the code, so change it if the answer is "before".
- **Who packs orders?** The tests pack as the order's owner because there is no staff login. Once there is one, the three tests that pack need to use it.
- **Which time zone should the date use?** The page shows the UTC date, which can differ from the customer's own date near midnight.
- **Should the coupon be limited?** `WELCOME10` sounds like a first-order offer, but it works on every order. It is also case-sensitive.

**Also noticed, not tested:**
- If an order is packed while the page is open, a failed cancel shows the error, but the page still says "received" and keeps the button.
- Opening the shop with a query string, such as `/?utm_source=mail`, returns a "Nothing here" error instead of the page.