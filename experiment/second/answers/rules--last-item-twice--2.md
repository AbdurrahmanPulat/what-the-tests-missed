Save this one folder below the helper, for example as `tests/e2e/shop.spec.js`, so that `../shop.js` resolves.

```js
import { test, expect } from '../shop.js'

// A second API customer, separate from both `request` and `page`.
const withOther = test.extend({
  other: async ({ playwright, baseURL }, use) => {
    const context = await playwright.request.newContext({ baseURL })
    await use(context)
    await context.dispose()
  },
})

const item = (sku, qty = 1) => ({ sku, qty })

const order = (api, items, coupon) =>
  api.post('/api/orders', { data: { items, coupon } })

async function placed(api, items, coupon) {
  const res = await order(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stock(api) {
  const res = await api.get('/api/products')
  expect(res.status()).toBe(200)
  return Object.fromEntries((await res.json()).map((p) => [p.sku, p.stock]))
}

async function orders(api) {
  const res = await api.get('/api/orders')
  expect(res.status()).toBe(200)
  return res.json()
}

async function expectRefused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.any(String) })
}

const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 }

test.describe('API: products and placing orders', () => {
  test('lists the products with prices in cents and their stock', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('saves the order as received and takes the items from stock', async ({ request }) => {
    const created = await placed(request, [item('lamp', 2), item('bulb', 3)])
    expect(created).toMatchObject({ status: 'received', items: [item('lamp', 2), item('bulb', 3)] })
    expect(created).not.toHaveProperty('customer')

    const saved = await request.get(`/api/orders/${created.id}`)
    expect(saved.status()).toBe(200)
    expect(await saved.json()).toEqual(created)
    expect(await orders(request)).toEqual([created])
    expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
  })

  test('accepts a quantity of 10', async ({ request }) => {
    await placed(request, [item('bulb', 10)])
    expect((await stock(request)).bulb).toBe(40)
  })

  test('sells the whole stock and then refuses more', async ({ request }) => {
    await placed(request, [item('lamp', 5)])
    await expectRefused(await order(request, [item('lamp')]), 409)
    expect((await stock(request)).lamp).toBe(0)
  })

  test('takes nothing when one item of an order is short', async ({ request }) => {
    await expectRefused(await order(request, [item('bulb', 2), item('lamp', 6)]), 409)
    expect(await stock(request)).toEqual(FULL_STOCK)
    expect(await orders(request)).toEqual([])
  })

  const invalid = [
    ['no items field', {}],
    ['an empty list', { items: [] }],
    ['items that are not a list', { items: item('lamp') }],
    ['an empty item', { items: [null] }],
    ['an unknown product', { items: [item('sofa')] }],
    ['the same product twice', { items: [item('bulb'), item('bulb')] }],
    ['a quantity of 0', { items: [item('bulb', 0)] }],
    ['a negative quantity', { items: [item('bulb', -1)] }],
    ['a quantity of 11', { items: [item('bulb', 11)] }],
    ['a fractional quantity', { items: [item('bulb', 1.5)] }],
    ['a quantity as text', { items: [item('bulb', '2')] }],
    ['a missing quantity', { items: [{ sku: 'bulb' }] }],
    ['one good and one bad item', { items: [item('lamp'), item('bulb', 0)] }],
    ['an unknown coupon', { items: [item('lamp')], coupon: 'WELCOME20' }],
  ]
  for (const [what, data] of invalid) {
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

  withOther('gives the last item to only one of two simultaneous customers', async ({ request, other }) => {
    await placed(request, [item('lamp', 4)])

    const answers = await Promise.all([order(request, [item('lamp')]), order(other, [item('lamp')])])

    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
  })
})

test.describe('API: price', () => {
  // name, items, coupon, subtotal, discount, shipping, total
  const cases = [
    ['charges shipping below 50.00', [item('lamp')], undefined, 4000, 0, 500, 4500],
    ['charges shipping at 49.98', [item('shade', 2), item('bulb', 2)], undefined, 4998, 0, 500, 5498],
    ['ships free at exactly 50.00', [item('lamp'), item('bulb', 2)], undefined, 5000, 0, 0, 5000],
    ['judges free shipping after the discount', [item('lamp'), item('bulb', 3)], 'WELCOME10', 5500, 550, 500, 5450],
    ['ships free when still over 50.00 after the discount', [item('lamp'), item('bulb', 4)], 'WELCOME10', 6000, 600, 0, 5400],
    ['rounds the discount up to the nearest cent', [item('shade')], 'WELCOME10', 1999, 200, 500, 2299],
    ['rounds the discount down to the nearest cent', [item('shade', 6)], 'WELCOME10', 11994, 1199, 0, 10795],
  ]
  for (const [name, items, coupon, subtotal, discount, shipping, total] of cases) {
    test(name, async ({ request }) => {
      expect(await placed(request, items, coupon)).toMatchObject({ subtotal, discount, shipping, total })
    })
  }
})

test.describe('API: after the order', () => {
  test('cancelling a received order puts the items back, once', async ({ request }) => {
    const { id } = await placed(request, [item('lamp', 2), item('shade')])

    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
    expect(await stock(request)).toEqual(FULL_STOCK)

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  withOther('a packed order cannot be cancelled', async ({ request, other: warehouse }) => {
    const { id } = await placed(request, [item('lamp')])

    const packed = await warehouse.post(`/api/orders/${id}/pack`)
    expect(packed.status()).toBe(200)
    expect(await packed.json()).toMatchObject({ id, status: 'packed' })

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'packed' })
    expect((await stock(request)).lamp).toBe(4)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await placed(request, [item('lamp')])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)

    await expectRefused(await request.post(`/api/orders/${id}/pack`), 409)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'cancelled' })
  })

  withOther('another customer cannot see or cancel an order', async ({ request, other }) => {
    const created = await placed(request, [item('lamp')])

    await expectRefused(await other.get(`/api/orders/${created.id}`), 404)
    await expectRefused(await other.post(`/api/orders/${created.id}/cancel`), 404)
    expect(await orders(other)).toEqual([])

    expect(await orders(request)).toEqual([created])
    expect((await stock(request)).lamp).toBe(4)
  })

  test('an order that was never placed is not found', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/9999'), 404)
    await expectRefused(await request.post('/api/orders/9999/cancel'), 404)
    await expectRefused(await request.post('/api/orders/9999/pack'), 404)
  })
})

test.describe('Page', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  const field = (page, name) => page.getByLabel(name)
  const confirmation = (page) => page.getByRole('region', { name: 'Order' })
  const placeButton = (page) => page.getByRole('button', { name: 'Place order' })

  test('shows the confirmation for an order with a coupon', async ({ page }) => {
    await field(page, 'Desk lamp').fill('1')
    await field(page, 'Warm bulb').fill('4')
    await field(page, 'Coupon').fill('WELCOME10')
    await placeButton(page).click()

    const box = confirmation(page)
    await expect(box.getByRole('heading')).toHaveText('Order 1048 received')
    await expect(box.getByText('Total 54.00', { exact: true })).toBeVisible()
    await expect(box.getByRole('button', { name: 'Cancel order' })).toBeVisible()
    expect(await orders(page.request)).toMatchObject([{ id: 1048, status: 'received', total: 5400 }])
  })

  test('cancels an order and puts the item back', async ({ page }) => {
    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).click()
    const box = confirmation(page)
    await box.getByRole('button', { name: 'Cancel order' }).click()

    await expect(box.getByRole('heading')).toHaveText('Order 1048 cancelled')
    await expect(box.getByRole('button', { name: 'Cancel order' })).toBeHidden()
    expect((await stock(page.request)).lamp).toBe(5)
  })

  test('says why an order packed in the meantime cannot be cancelled', async ({ page, request }) => {
    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).click()
    await expect(confirmation(page).getByRole('heading')).toHaveText('Order 1048 received')
    expect((await request.post('/api/orders/1048/pack')).status()).toBe(200)

    await confirmation(page).getByRole('button', { name: 'Cancel order' }).click()

    await expect(page.getByRole('alert')).toContainText('can no longer be cancelled')
    expect((await stock(page.request)).lamp).toBe(4)
  })

  test('makes one order when the button is double-clicked', async ({ page }) => {
    const posts = []
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/orders') posts.push(r)
    })

    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).dblclick()

    await expect(confirmation(page).getByRole('heading')).toHaveText('Order 1048 received')
    expect(posts).toHaveLength(1)
    expect(await orders(page.request)).toHaveLength(1)
    expect((await stock(page.request)).lamp).toBe(4)
  })

  const refusals = [
    ['nothing is chosen', {}, /at least one product/],
    ['the quantity is over 10', { 'Warm bulb': '11' }, /1 to 10/],
    ['there is not enough stock', { 'Desk lamp': '6' }, /Only 5 of Desk lamp left/],
    ['the coupon is unknown', { 'Desk lamp': '1', Coupon: 'NOPE' }, /coupon/i],
  ]
  for (const [when, values, reason] of refusals) {
    test(`says why when ${when}`, async ({ page }) => {
      await expect(field(page, 'Desk lamp')).toBeVisible()
      for (const [name, value] of Object.entries(values)) await field(page, name).fill(value)
      await placeButton(page).click()

      await expect(page.getByRole('alert')).toHaveText(reason)
      await expect(confirmation(page)).toBeHidden()
      await expect(placeButton(page)).toBeEnabled()
      expect(await orders(page.request)).toEqual([])
    })
  }

  test('clears the error once the order is corrected', async ({ page }) => {
    await field(page, 'Desk lamp').fill('6')
    await placeButton(page).click()
    await expect(page.getByRole('alert')).toContainText('Only 5')

    await field(page, 'Desk lamp').fill('5')
    await placeButton(page).click()

    await expect(confirmation(page).getByRole('heading')).toHaveText('Order 1048 received')
    await expect(page.getByRole('alert')).toBeEmpty()
  })
})

// The day shown is Istanbul's, even where the customer's own date is different.
const days = [
  { where: 'America/New_York', now: '2026-03-04T22:30:00Z' }, // 5 March 01:30 in Istanbul, 4 March in New York
  { where: 'Pacific/Auckland', now: '2026-03-05T20:30:00Z' }, // 5 March 23:30 in Istanbul, 6 March in Auckland
]
for (const { where, now } of days) {
  test.describe(`Order day for a customer in ${where}`, () => {
    test.use({ now, timezoneId: where })

    test('is the day in Istanbul', async ({ page }) => {
      await page.goto('/')
      await page.getByLabel('Desk lamp').fill('1')
      await page.getByRole('button', { name: 'Place order' }).click()

      const box = page.getByRole('region', { name: 'Order' })
      await expect(box.getByText('Placed on 5 March', { exact: true })).toBeVisible()
      expect(await orders(page.request)).toMatchObject([{ placedAt: new Date(now).toISOString() }])
    })
  })
}
```

**For the team**

I haven't run these tests. The points below come from reading the code.

1. **Expect one failure: the shop can sell the same last item twice.** `place()` checks the stock, waits in `record()`, and only then subtracts. Two orders arriving during that wait both pass the check, so stock can go to -1. The test `gives the last item to only one of two simultaneous customers` should stay failing until this is fixed. One fix is to subtract the stock before `await record()`, and put it back if saving fails.

2. **Anyone can call the pack endpoint.** Order numbers are sequential, so any visitor can pack a stranger's order. That returns the order's contents and stops its owner from cancelling it. The rules say the warehouse calls this endpoint but not how the shop recognises the warehouse, so no test forbids it. I suggest deciding that and then adding one.

3. **Double-clicking "Cancel order" will probably show an error after a successful cancel.** Unlike "Place order", the button isn't disabled while the request runs, so the second click can get a 409. The rules only cover double-clicks on "Place order", so I didn't test this.