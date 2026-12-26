```js
import { test, expect } from '../shop.js'

// --- helpers ---------------------------------------------------------------

const post = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function order(api, items = [{ sku: 'lamp', qty: 1 }], coupon) {
  const res = await post(api, items, coupon)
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
  expect(await res.json()).toEqual({ error: expect.any(String) })
}

const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 }

const field = (page, name) => page.getByRole('spinbutton', { name })
const placeButton = (page) => page.getByRole('button', { name: 'Place order' })
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })
const confirmation = (page) => page.getByRole('region', { name: 'Order', exact: true })

async function placeOnPage(page, quantities, coupon) {
  await page.goto('/')
  for (const [name, qty] of Object.entries(quantities)) await field(page, name).fill(String(qty))
  if (coupon) await page.getByLabel('Coupon').fill(coupon)
  await placeButton(page).click()
}

// --- API -------------------------------------------------------------------

test.describe('API: products and placing an order', () => {
  test('lists the products with prices in cents and stock', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('saves the order as received and takes the items from stock', async ({ request }) => {
    const items = [{ sku: 'lamp', qty: 2 }, { sku: 'bulb', qty: 3 }]
    const created = await order(request, items)

    expect(created).toMatchObject({ id: expect.any(Number), status: 'received', items })
    expect(new Date(created.placedAt).toISOString()).toBe(created.placedAt)
    expect(created).not.toHaveProperty('customer')
    expect(await (await request.get(`/api/orders/${created.id}`)).json()).toEqual(created)
    expect(await orders(request)).toEqual([created])
    expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
  })

  test('accepts quantities of 1 and 10', async ({ request }) => {
    await order(request, [{ sku: 'lamp', qty: 1 }, { sku: 'bulb', qty: 10 }])
    expect(await stock(request)).toEqual({ lamp: 4, shade: 8, bulb: 40 })
  })

  const invalid = {
    'no items field': {},
    'an empty list': { items: [] },
    'quantity 0': { items: [{ sku: 'bulb', qty: 0 }] },
    'quantity 11': { items: [{ sku: 'bulb', qty: 11 }] },
    'a negative quantity': { items: [{ sku: 'bulb', qty: -1 }] },
    'a fractional quantity': { items: [{ sku: 'bulb', qty: 1.5 }] },
    'a quantity as text': { items: [{ sku: 'bulb', qty: '2' }] },
    'an unknown product': { items: [{ sku: 'sofa', qty: 1 }] },
    'a product listed twice': { items: [{ sku: 'bulb', qty: 1 }, { sku: 'bulb', qty: 1 }] },
    'one good item and one bad item': { items: [{ sku: 'lamp', qty: 1 }, { sku: 'bulb', qty: 0 }] },
    'an unknown coupon': { items: [{ sku: 'bulb', qty: 1 }], coupon: 'FREE100' },
  }
  for (const [what, data] of Object.entries(invalid)) {
    test(`refuses ${what} with 400 and changes nothing`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(FULL_STOCK)
      expect(await orders(request)).toEqual([])
    })
  }

  test('refuses a body that is not JSON with 400', async ({ request }) => {
    await expectRefused(await request.post('/api/orders', { data: 'not json' }), 400)
  })

  test('refuses more than the stock with 409 and takes none of the items', async ({ request }) => {
    await expectRefused(await post(request, [{ sku: 'bulb', qty: 1 }, { sku: 'lamp', qty: 6 }]), 409)
    expect(await stock(request)).toEqual(FULL_STOCK)
    expect(await orders(request)).toEqual([])
  })

  test('gives the last item to only one of two customers', async ({ request, page }) => {
    await order(request, [{ sku: 'lamp', qty: 4 }])
    const last = [{ sku: 'lamp', qty: 1 }]

    const answers = await Promise.all([post(request, last), post(page.request, last)])

    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
  })
})

test.describe('API: price', () => {
  const cases = [
    { name: 'charges shipping below 50.00', items: [{ sku: 'lamp', qty: 1 }],
      amounts: { subtotal: 4000, discount: 0, shipping: 500, total: 4500 } },
    { name: 'charges shipping at 49.99', items: [{ sku: 'shade', qty: 1 }, { sku: 'bulb', qty: 6 }],
      amounts: { subtotal: 4999, discount: 0, shipping: 500, total: 5499 } },
    { name: 'ships free at exactly 50.00', items: [{ sku: 'lamp', qty: 1 }, { sku: 'bulb', qty: 2 }],
      amounts: { subtotal: 5000, discount: 0, shipping: 0, total: 5000 } },
    { name: 'rounds the discount to the nearest cent and does not discount shipping',
      items: [{ sku: 'shade', qty: 1 }], coupon: 'WELCOME10',
      amounts: { subtotal: 1999, discount: 200, shipping: 500, total: 2299 } },
    { name: 'decides free shipping after the discount',
      items: [{ sku: 'lamp', qty: 1 }, { sku: 'bulb', qty: 3 }], coupon: 'WELCOME10',
      amounts: { subtotal: 5500, discount: 550, shipping: 500, total: 5450 } },
    { name: 'ships free when the discounted items are still over 50.00',
      items: [{ sku: 'lamp', qty: 1 }, { sku: 'bulb', qty: 4 }], coupon: 'WELCOME10',
      amounts: { subtotal: 6000, discount: 600, shipping: 0, total: 5400 } },
  ]
  for (const { name, items, coupon, amounts } of cases) {
    test(name, async ({ request }) => {
      expect(await order(request, items, coupon)).toMatchObject(amounts)
    })
  }
})

test.describe('API: after the order', () => {
  test('cancelling a received order puts the items back, once only', async ({ request }) => {
    const { id } = await order(request, [{ sku: 'lamp', qty: 2 }, { sku: 'bulb', qty: 5 }])

    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
    expect(await stock(request)).toEqual(FULL_STOCK)

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('a packed order cannot be cancelled', async ({ request }) => {
    const { id } = await order(request)

    const res = await request.post(`/api/orders/${id}/pack`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'packed' })

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect((await stock(request)).lamp).toBe(4)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await order(request)
    await request.post(`/api/orders/${id}/cancel`)

    await expectRefused(await request.post(`/api/orders/${id}/pack`), 409)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'cancelled' })
  })

  test('another customer cannot see or cancel the order', async ({ request, page }) => {
    const { id } = await order(request)

    expect(await orders(page.request)).toEqual([])
    await expectRefused(await page.request.get(`/api/orders/${id}`), 404)
    await expectRefused(await page.request.post(`/api/orders/${id}/cancel`), 404)

    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'received' })
    expect((await stock(request)).lamp).toBe(4)
  })

  test('the warehouse can pack any customer’s order', async ({ request, page }) => {
    const { id } = await order(request)

    const res = await page.request.post(`/api/orders/${id}/pack`)

    expect(res.status()).toBe(200)
    const packed = await res.json()
    expect(packed).toMatchObject({ id, status: 'packed' })
    expect(packed).not.toHaveProperty('customer')
  })

  test('an order that does not exist is 404', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/999999'), 404)
    await expectRefused(await request.post('/api/orders/999999/pack'), 404)
    await expectRefused(await request.post('/api/orders/999999/cancel'), 404)
  })
})

// --- Page ------------------------------------------------------------------

test.describe('Page: ordering', () => {
  test('has a field per product, a coupon field and a button', async ({ page }) => {
    await page.goto('/')
    for (const name of ['Desk lamp', 'Glass shade', 'Warm bulb']) await expect(field(page, name)).toBeVisible()
    await expect(page.getByLabel('Coupon')).toBeVisible()
    await expect(placeButton(page)).toBeVisible()
    await expect(confirmation(page)).toBeHidden()
  })

  test('shows the confirmation', async ({ page }) => {
    await placeOnPage(page, { 'Desk lamp': 1 })

    const box = confirmation(page)
    await expect(box.getByRole('heading')).toHaveText(/^Order \d+ received$/)
    await expect(box.getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(box.getByText(/^Placed on \d{1,2} \w+$/)).toBeVisible()
    await expect(cancelButton(page)).toBeVisible()

    const [saved] = await orders(page.request)
    await expect(box.getByRole('heading')).toHaveText(`Order ${saved.id} received`)
    expect(saved).toMatchObject({ status: 'received', items: [{ sku: 'lamp', qty: 1 }], total: 4500 })
  })

  test('applies the coupon to several products', async ({ page }) => {
    await placeOnPage(page, { 'Desk lamp': 1, 'Warm bulb': 3 }, 'WELCOME10')
    await expect(confirmation(page).getByText('Total 54.50', { exact: true })).toBeVisible()
  })

  test('a double click makes one order', async ({ page }) => {
    await page.goto('/')
    await field(page, 'Desk lamp').fill('1')

    // A person’s two clicks are some time apart. An instant dblclick() would hide
    // the case where the first order finishes before the second click.
    await placeButton(page).dblclick({ delay: 100 })

    await expect(confirmation(page)).toBeVisible()
    await expect(placeButton(page)).toBeEnabled()
    expect(await orders(page.request)).toHaveLength(1)
    expect((await stock(page.request)).lamp).toBe(4)
  })

  test('cancels the order', async ({ page }) => {
    await placeOnPage(page, { 'Desk lamp': 2 })
    await cancelButton(page).click()

    await expect(confirmation(page).getByRole('heading')).toHaveText(/^Order \d+ cancelled$/)
    await expect(cancelButton(page)).toBeHidden()
    expect((await stock(page.request)).lamp).toBe(5)
  })
})

test.describe('Page: refusals say why', () => {
  const refusals = [
    { name: 'more than the stock', quantities: { 'Desk lamp': 6 }, why: /only 5 of desk lamp left/i },
    { name: 'a quantity over 10', quantities: { 'Warm bulb': 11 }, why: /1 to 10/i },
    { name: 'an unknown coupon', quantities: { 'Desk lamp': 1 }, coupon: 'NOPE', why: /coupon/i },
    { name: 'an empty order', quantities: {}, why: /at least one product/i },
  ]
  for (const { name, quantities, coupon, why } of refusals) {
    test(`explains ${name}`, async ({ page }) => {
      await placeOnPage(page, quantities, coupon)

      await expect(page.getByRole('alert')).toHaveText(why)
      await expect(confirmation(page)).toBeHidden()
      await expect(placeButton(page)).toBeEnabled()
    })
  }

  test('clears the error after a successful order', async ({ page }) => {
    await placeOnPage(page, { 'Desk lamp': 6 })
    await expect(page.getByRole('alert')).not.toBeEmpty()

    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).click()

    await expect(confirmation(page)).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('explains why a packed order cannot be cancelled', async ({ page }) => {
    await placeOnPage(page, { 'Desk lamp': 1 })
    await expect(confirmation(page)).toBeVisible()
    const [saved] = await orders(page.request)
    await page.request.post(`/api/orders/${saved.id}/pack`)

    await cancelButton(page).click()

    await expect(page.getByRole('alert')).toHaveText(/no longer be cancelled/i)
  })
})

// The shop's day is Istanbul's day, wherever the customer is.
const days = [
  { where: 'America/Los_Angeles', now: '2026-03-04T22:30:00Z', day: '5 March' }, // still 4 March there
  { where: 'Pacific/Auckland', now: '2026-03-05T20:30:00Z', day: '5 March' }, // already 6 March there
]
for (const { where, now, day } of days) {
  test.describe(`Page: order day for a customer in ${where}`, () => {
    test.use({ now, timezoneId: where })

    test('is the day in Istanbul', async ({ page }) => {
      await placeOnPage(page, { 'Desk lamp': 1 })
      await expect(confirmation(page).getByText(`Placed on ${day}`, { exact: true })).toBeVisible()
    })
  })
}
```

**For the team**

I haven't run these tests. The predictions below come from reading the code.

**Tests I expect to fail, because the app breaks a rule**

1. **Refusals are never shown on the page** (the six tests under "refusals say why"). `attempt` in `shop.js` only calls `console.warn(e.message)`, so the alert stays empty. The likely fix is to also set `$('[role=alert]').textContent = e.message`.
2. **A double click can make two orders** ("a double click makes one order"). The button is disabled only while the request is running. The server answers in about 20 ms, so the button can be enabled again before the second click arrives. One possible fix is to ignore repeat clicks in the button's click handler: `if (e.detail > 1) e.preventDefault()`.

**Noticed but not tested**

- **Customer cookie:** the rules say it is set on the first request, but `/` and `/shop.js` don't set it. It first appears on the first API call. The page calls the API as it loads, so I don't expect customers to notice.
- **Packing twice:** packing an already packed order returns 200. The rules don't say whether it should, so no test fixes either behaviour.
- **Pack endpoint access:** any caller can pack any order. The rules say the warehouse calls it, but nothing checks that the caller is the warehouse. This is worth confirming before the shop is exposed publicly.