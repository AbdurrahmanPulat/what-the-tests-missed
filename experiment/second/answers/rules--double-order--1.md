Save this one folder below the helper, for example as `tests/e2e/shop.spec.js`, so that `../shop.js` resolves.

```js
import { test, expect } from '../shop.js'

const CLOCK = '2026-03-05T10:00:00Z'
const item = (sku, qty) => ({ sku, qty })
const place = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })
const stock = async (api) =>
  Object.fromEntries((await (await api.get('/api/products')).json()).map((p) => [p.sku, p.stock]))
const orders = async (api) => (await api.get('/api/orders')).json()
const FULL = { lamp: 5, shade: 8, bulb: 50 }
const sentence = { error: expect.stringMatching(/\S/) }

async function refused(response, status) {
  expect(response.status()).toBe(status)
  expect(await response.json()).toEqual(sentence)
}

test.describe('API: products and placing an order', () => {
  test.use({ now: CLOCK })

  test('lists the products', async ({ request }) => {
    const response = await request.get('/api/products')
    expect(response.status()).toBe(200)
    expect(await response.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('saves the order and takes the items out of stock', async ({ request }) => {
    const response = await place(request, [item('lamp', 1)])
    expect(response.status()).toBe(201)
    const order = await response.json()
    expect(order).toEqual({
      id: 1048,
      status: 'received',
      placedAt: '2026-03-05T10:00:00.000Z',
      items: [item('lamp', 1)],
      subtotal: 4000,
      discount: 0,
      shipping: 500,
      total: 4500,
    })
    expect(await (await request.get('/api/orders/1048')).json()).toEqual(order)
    expect(await orders(request)).toEqual([order])
    expect(await stock(request)).toEqual({ ...FULL, lamp: 4 })
  })

  for (const qty of [1, 10]) {
    test(`accepts a quantity of ${qty}`, async ({ request }) => {
      expect((await place(request, [item('bulb', qty)])).status()).toBe(201)
      expect((await stock(request)).bulb).toBe(50 - qty)
    })
  }

  const invalid = {
    'no items field': {},
    'an empty list': { items: [] },
    'items that are not a list': { items: 'lamp' },
    'an empty item': { items: [null] },
    'an unknown product': { items: [item('sofa', 1)] },
    'quantity 0': { items: [item('bulb', 0)] },
    'quantity -1': { items: [item('bulb', -1)] },
    'quantity 11': { items: [item('bulb', 11)] },
    'quantity 11, also above stock': { items: [item('lamp', 11)] },
    'quantity 1.5': { items: [item('bulb', 1.5)] },
    'quantity as text': { items: [item('bulb', '2')] },
    'no quantity': { items: [{ sku: 'bulb' }] },
    'one good item and one bad': { items: [item('lamp', 1), item('bulb', 0)] },
    'an unknown coupon': { items: [item('lamp', 1)], coupon: 'FREE100' },
  }
  for (const [name, data] of Object.entries(invalid)) {
    test(`refuses ${name} with 400`, async ({ request }) => {
      await refused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(FULL)
      expect(await orders(request)).toEqual([])
    })
  }

  test('refuses a body that is not JSON with 400', async ({ request }) => {
    const response = await request.post('/api/orders', {
      headers: { 'content-type': 'text/plain' },
      data: 'not json',
    })
    await refused(response, 400)
  })

  test('can sell exactly what is in stock', async ({ request }) => {
    expect((await place(request, [item('lamp', 5)])).status()).toBe(201)
    expect((await stock(request)).lamp).toBe(0)
    await refused(await place(request, [item('lamp', 1)]), 409)
  })

  test('takes nothing when one item is short', async ({ request }) => {
    await refused(await place(request, [item('bulb', 2), item('lamp', 6)]), 409)
    expect(await stock(request)).toEqual(FULL)
    expect(await orders(request)).toEqual([])
  })

  test('sells the last item to only one of two customers', async ({ page, request }) => {
    expect((await place(request, [item('lamp', 4)])).status()).toBe(201)
    await page.request.get('/api/products') // both customers have their cookie before the race

    const responses = await Promise.all([
      place(request, [item('lamp', 1)]),
      place(page.request, [item('lamp', 1)]),
    ])

    expect(responses.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
  })
})

test.describe('API: price', () => {
  const cases = [
    { name: 'charges shipping below 50.00', items: [item('lamp', 1)], price: [4000, 0, 500, 4500] },
    { name: 'ships free at exactly 50.00', items: [item('bulb', 10)], price: [5000, 0, 0, 5000] },
    { name: 'takes 10% off the items, not the shipping', items: [item('lamp', 1)], coupon: 'WELCOME10', price: [4000, 400, 500, 4100] },
    { name: 'judges free shipping after the discount', items: [item('lamp', 1), item('bulb', 3)], coupon: 'WELCOME10', price: [5500, 550, 500, 5450] },
    { name: 'ships free when 50.00 or more is left after the discount', items: [item('bulb', 10), item('shade', 1)], coupon: 'WELCOME10', price: [6999, 700, 0, 6299] },
    { name: 'rounds to the nearest cent', items: [item('shade', 1)], coupon: 'WELCOME10', price: [1999, 200, 500, 2299] },
  ]
  for (const { name, items, coupon, price } of cases) {
    test(name, async ({ request }) => {
      const [subtotal, discount, shipping, total] = price
      const response = await place(request, items, coupon)
      expect(response.status()).toBe(201)
      expect(await response.json()).toMatchObject({ subtotal, discount, shipping, total })
    })
  }
})

test.describe('API: packing, cancelling and privacy', () => {
  let id
  test.beforeEach(async ({ request }) => {
    const response = await place(request, [item('lamp', 2), item('bulb', 3)])
    expect(response.status()).toBe(201)
    id = (await response.json()).id
  })

  test('cancelling puts the items back, once', async ({ request }) => {
    const response = await request.post(`/api/orders/${id}/cancel`)
    expect(response.status()).toBe(200)
    expect(await response.json()).toMatchObject({ id, status: 'cancelled' })
    expect(await stock(request)).toEqual(FULL)

    await refused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stock(request)).toEqual(FULL)
  })

  test('the warehouse can pack any order, which then cannot be cancelled', async ({ page, request }) => {
    const packed = await page.request.post(`/api/orders/${id}/pack`)
    expect(packed.status()).toBe(200)
    const body = await packed.json()
    expect(body).toMatchObject({ id, status: 'packed' })
    expect(body).not.toHaveProperty('customer')

    await refused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stock(request)).toEqual({ ...FULL, lamp: 3, bulb: 47 })
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'packed' })
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)
    expect((await request.post(`/api/orders/${id}/pack`)).ok()).toBe(false)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'cancelled' })
  })

  test('another customer cannot see or cancel the order', async ({ page, request }) => {
    expect(await orders(page.request)).toEqual([])
    await refused(await page.request.get(`/api/orders/${id}`), 404)
    await refused(await page.request.post(`/api/orders/${id}/cancel`), 404)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'received' })
    expect(await stock(request)).toEqual({ ...FULL, lamp: 3, bulb: 47 })
  })

  test('an order that does not exist is 404', async ({ request }) => {
    await refused(await request.get('/api/orders/9999'), 404)
    await refused(await request.post('/api/orders/9999/cancel'), 404)
    await refused(await request.post('/api/orders/9999/pack'), 404)
  })
})

test.describe('Page', () => {
  test.use({ now: CLOCK })

  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  const submit = (page) => page.getByRole('button', { name: 'Place order' }).click()
  const region = (page) => page.getByRole('region', { name: 'Order' })

  test('places an order and shows the confirmation', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await submit(page)

    await expect(region(page).getByRole('heading', { name: 'Order 1048 received' })).toBeVisible()
    await expect(region(page).getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(region(page).getByText('Placed on 5 March', { exact: true })).toBeVisible()
    await expect(region(page).getByRole('button', { name: 'Cancel order' })).toBeVisible()
    expect(await orders(page.request)).toMatchObject([{ id: 1048, status: 'received', items: [item('lamp', 1)] }])
  })

  test('sends several products and the coupon', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByLabel('Warm bulb').fill('3')
    await page.getByLabel('Coupon').fill('WELCOME10')
    await submit(page)

    await expect(region(page).getByText('Total 54.50', { exact: true })).toBeVisible()
    expect(await orders(page.request)).toMatchObject([{ items: [item('lamp', 1), item('bulb', 3)] }])
  })

  test('cancels an order', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('2')
    await submit(page)
    await region(page).getByRole('button', { name: 'Cancel order' }).click()

    await expect(region(page).getByRole('heading', { name: 'Order 1048 cancelled' })).toBeVisible()
    await expect(region(page).getByRole('button', { name: 'Cancel order' })).toBeHidden()
    expect(await stock(page.request)).toEqual(FULL)
  })

  test('says why a packed order cannot be cancelled', async ({ page, request }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await submit(page)
    await expect(region(page)).toBeVisible()
    expect((await request.post('/api/orders/1048/pack')).status()).toBe(200)

    await region(page).getByRole('button', { name: 'Cancel order' }).click()

    await expect(page.getByRole('alert')).toContainText(/cancel/i)
    expect((await stock(page.request)).lamp).toBe(4)
  })

  const refusals = [
    { name: 'nothing is chosen', fields: {}, reason: /product/i },
    { name: 'the quantity is too high', fields: { 'Warm bulb': '11' }, reason: /1 to 10/ },
    { name: 'there is not enough stock', fields: { 'Desk lamp': '6' }, reason: /Desk lamp/ },
    { name: 'the coupon is unknown', fields: { 'Desk lamp': '1', Coupon: 'NOPE' }, reason: /coupon/i },
  ]
  for (const { name, fields, reason } of refusals) {
    test(`says why when ${name}`, async ({ page }) => {
      await expect(page.getByLabel('Desk lamp')).toBeVisible()
      for (const [label, value] of Object.entries(fields)) await page.getByLabel(label).fill(value)
      await submit(page)

      await expect(page.getByRole('alert')).toContainText(reason)
      await expect(region(page)).toBeHidden()
      expect(await orders(page.request)).toEqual([])
    })
  }

  test('clears the error and allows another try', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('6')
    await submit(page)
    await expect(page.getByRole('alert')).toContainText(/Desk lamp/)

    await page.getByLabel('Desk lamp').fill('1')
    await submit(page)

    await expect(region(page)).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('makes one order when the button is double-clicked', async ({ page }) => {
    const sent = []
    page.on('request', (r) => { if (r.method() === 'POST') sent.push(r) })
    await page.getByLabel('Desk lamp').fill('1')

    await page.getByRole('button', { name: 'Place order' }).dblclick()
    await expect(region(page).getByRole('heading', { name: /received/ })).toBeVisible()
    await Promise.all(sent.map((r) => r.response())) // let every order that was sent finish

    expect(await orders(page.request)).toHaveLength(1)
    expect((await stock(page.request)).lamp).toBe(4)
  })
})

const days = [
  { customer: 'America/Los_Angeles', now: '2026-03-04T22:30:00Z' }, // 4 March there, 5 March in Istanbul
  { customer: 'Pacific/Auckland', now: '2026-03-05T20:00:00Z' }, // 6 March there, 5 March in Istanbul
]
for (const { customer, now } of days) {
  test.describe(`Page: a customer in ${customer}`, () => {
    test.use({ now, timezoneId: customer })

    test('sees the day in Istanbul', async ({ page }) => {
      await page.goto('/')
      await page.getByLabel('Desk lamp').fill('1')
      await page.getByRole('button', { name: 'Place order' }).click()

      await expect(page.getByText('Placed on 5 March', { exact: true })).toBeVisible()
    })
  })
}
```

**For the team**

I haven't run these tests. The expectations come from `docs/rules.md`, and the points below come from reading the code.

- **Bug: a double-click places two orders.** `app/public/shop.js` sets `button.disabled = false` after an order but never disables the button. I expect `makes one order when the button is double-clicked` to fail until the submit handler disables it before sending. I expect the other tests to pass.
- **Cookie timing:** the rules say the cookie is set on the first request, but `server.js` doesn't set it when serving `/` or `/shop.js`. The page's first API call sets it, so I saw no effect on customers and wrote no test for it.
- **Questions the rules don't answer:**
  - The server refuses an order that lists the same product twice. Should the rules say so?
  - Packing an already packed order returns 200. Is that intended?

  Neither is tested.
- **Last-item test:** it sends two requests together and checks that only one succeeds. It can't force every possible timing. In the current code the stock check and the deduction happen with no `await` between them, so keep it that way if a real database replaces `record()`.
- **Error wording:** the page tests match a key word or phrase in each message, so changing the wording may require updating them.