```js
// tests/e2e/shop.spec.js (move it if your testDir differs, and keep the import path in step)
import { test, expect } from '../shop.js'

const place = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })
const item = (sku, qty = 1) => ({ sku, qty })

async function placed(api, items = [item('lamp')], coupon) {
  const res = await place(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}

async function stockOf(api, sku) {
  const products = await (await api.get('/api/products')).json()
  return products.find((p) => p.sku === sku).stock
}

async function refused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.stringMatching(/\S/) })
}

const statusOf = async (api, id) => (await (await api.get(`/api/orders/${id}`)).json()).status

test.describe('API: products and ordering', () => {
  test('lists the products with prices in cents', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('saves the order as received and takes the items from stock', async ({ request }) => {
    const order = await placed(request, [item('lamp', 2), item('bulb', 3)])
    expect(order).toMatchObject({ status: 'received', items: [item('lamp', 2), item('bulb', 3)] })
    expect(Number.isNaN(Date.parse(order.placedAt))).toBe(false)
    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toEqual(order)
    expect(await stockOf(request, 'lamp')).toBe(3)
    expect(await stockOf(request, 'bulb')).toBe(47)
  })

  for (const qty of [1, 10]) {
    test(`accepts a quantity of ${qty}`, async ({ request }) => {
      await placed(request, [item('bulb', qty)])
      expect(await stockOf(request, 'bulb')).toBe(50 - qty)
    })
  }

  const invalid = {
    'no items field': {},
    'an empty list of items': { items: [] },
    'quantity 0': { items: [item('bulb', 0)] },
    'quantity 11': { items: [item('bulb', 11)] },
    'a negative quantity': { items: [item('bulb', -1)] },
    'a fractional quantity': { items: [item('bulb', 1.5)] },
    'a quantity as text': { items: [item('bulb', '1')] },
    'a missing quantity': { items: [{ sku: 'bulb' }] },
    'an unknown product': { items: [item('sofa')] },
    'a null item': { items: [null] },
    'one bad item among good ones': { items: [item('lamp'), item('bulb', 0)] },
    'an unknown coupon': { items: [item('lamp')], coupon: 'FREE100' },
  }
  for (const [what, data] of Object.entries(invalid)) {
    test(`refuses ${what} with 400`, async ({ request }) => {
      await refused(await request.post('/api/orders', { data }), 400)
      expect(await (await request.get('/api/orders')).json()).toEqual([])
      expect(await stockOf(request, 'lamp')).toBe(5)
      expect(await stockOf(request, 'bulb')).toBe(50)
    })
  }

  test('refuses a body that is not JSON with 400', async ({ request }) => {
    await refused(await request.post('/api/orders', { data: Buffer.from('{') }), 400)
  })

  test('refuses more than the stock with 409 and takes nothing', async ({ request }) => {
    await refused(await place(request, [item('bulb', 2), item('lamp', 6)]), 409)
    expect(await stockOf(request, 'bulb')).toBe(50)
    expect(await stockOf(request, 'lamp')).toBe(5)
    expect(await (await request.get('/api/orders')).json()).toEqual([])
  })

  test('allows the whole stock to be bought, then no more', async ({ request }) => {
    await placed(request, [item('lamp', 5)])
    expect(await stockOf(request, 'lamp')).toBe(0)
    await refused(await place(request, [item('lamp')]), 409)
  })

  test('gives the last item to only one of two simultaneous customers', async ({ request, page }) => {
    await placed(request, [item('lamp', 4)])
    const answers = await Promise.all([
      place(request, [item('lamp')]),
      place(page.request, [item('lamp')]),
    ])
    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect(await stockOf(request, 'lamp')).toBe(0)
  })
})

test.describe('API: price', () => {
  const cases = [
    { name: 'adds shipping below 50.00', items: [item('shade', 2), item('bulb', 2)], amounts: [4998, 0, 500, 5498] },
    { name: 'ships free at exactly 50.00', items: [item('bulb', 10)], amounts: [5000, 0, 0, 5000] },
    { name: 'takes 10% off the items, not off shipping', items: [item('lamp')], coupon: 'WELCOME10', amounts: [4000, 400, 500, 4100] },
    { name: 'rounds the discount to the nearest cent', items: [item('shade')], coupon: 'WELCOME10', amounts: [1999, 200, 500, 2299] },
    { name: 'charges shipping when the discount drops the items below 50.00', items: [item('lamp'), item('bulb', 3)], coupon: 'WELCOME10', amounts: [5500, 550, 500, 5450] },
    { name: 'ships free when the items stay above 50.00 after discount', items: [item('lamp'), item('shade')], coupon: 'WELCOME10', amounts: [5999, 600, 0, 5399] },
  ]
  for (const { name, items, coupon, amounts } of cases) {
    test(name, async ({ request }) => {
      const [subtotal, discount, shipping, total] = amounts
      expect(await placed(request, items, coupon)).toMatchObject({ subtotal, discount, shipping, total })
    })
  }
})

test.describe('API: after the order', () => {
  test('the warehouse can pack any order', async ({ request, page }) => {
    const { id } = await placed(request)
    const res = await page.request.post(`/api/orders/${id}/pack`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'packed' })
    expect(await statusOf(request, id)).toBe('packed')
  })

  test('cancelling puts the items back, only once', async ({ request }) => {
    const { id } = await placed(request, [item('lamp', 2), item('bulb', 3)])
    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
    await refused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stockOf(request, 'lamp')).toBe(5)
    expect(await stockOf(request, 'bulb')).toBe(50)
  })

  test('a packed order cannot be cancelled', async ({ request }) => {
    const { id } = await placed(request)
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)
    await refused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await statusOf(request, id)).toBe('packed')
    expect(await stockOf(request, 'lamp')).toBe(4)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await placed(request)
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)
    expect((await request.post(`/api/orders/${id}/pack`)).ok()).toBe(false)
    expect(await statusOf(request, id)).toBe('cancelled')
  })

  test('an order that does not exist is 404', async ({ request }) => {
    await refused(await request.get('/api/orders/9999'), 404)
    await refused(await request.post('/api/orders/9999/pack'), 404)
    await refused(await request.post('/api/orders/9999/cancel'), 404)
  })
})

test.describe('API: other customers', () => {
  test('each customer lists only their own orders', async ({ request, page }) => {
    const mine = await placed(request)
    const theirs = await placed(page.request)
    expect(await (await request.get('/api/orders')).json()).toEqual([mine])
    expect(await (await page.request.get('/api/orders')).json()).toEqual([theirs])
  })

  test('cannot see someone else’s order', async ({ request, page }) => {
    const { id } = await placed(request)
    await refused(await page.request.get(`/api/orders/${id}`), 404)
  })

  test('cannot cancel someone else’s order', async ({ request, page }) => {
    const { id } = await placed(request)
    await refused(await page.request.post(`/api/orders/${id}/cancel`), 404)
    expect(await statusOf(request, id)).toBe('received')
    expect(await stockOf(request, 'lamp')).toBe(4)
  })
})

test.describe('Page', () => {
  const ui = (page) => {
    const region = page.getByRole('region', { name: 'Order' })
    return {
      region,
      heading: region.getByRole('heading'),
      alert: page.getByRole('alert'),
      place: page.getByRole('button', { name: 'Place order' }),
      cancel: page.getByRole('button', { name: 'Cancel order' }),
    }
  }

  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('places an order and shows the confirmation', async ({ page }) => {
    const shop = ui(page)
    await page.getByLabel('Desk lamp').fill('1')
    await shop.place.click()
    await expect(shop.heading).toHaveText('Order 1048 received')
    await expect(shop.region.getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(shop.region.getByText(/^Placed on \d{1,2} \w+$/)).toBeVisible()
    await expect(shop.cancel).toBeVisible()
    await expect(shop.alert).toHaveText('')
  })

  test('applies the coupon to several products', async ({ page }) => {
    const shop = ui(page)
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByLabel('Glass shade').fill('1')
    await page.getByLabel('Coupon').fill('WELCOME10')
    await shop.place.click()
    await expect(shop.region.getByText('Total 53.99', { exact: true })).toBeVisible()
  })

  test('cancels an order and returns the stock', async ({ page }) => {
    const shop = ui(page)
    await page.getByLabel('Desk lamp').fill('2')
    await shop.place.click()
    await shop.cancel.click()
    await expect(shop.heading).toHaveText('Order 1048 cancelled')
    await expect(shop.cancel).toBeHidden()
    expect(await stockOf(page.request, 'lamp')).toBe(5)
  })

  test('a double click makes one order', async ({ page }) => {
    const shop = ui(page)
    let posts = 0
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/orders') posts++
    })
    await page.getByLabel('Desk lamp').fill('1')
    await shop.place.dblclick()
    await expect(shop.heading).toHaveText('Order 1048 received')
    await expect(shop.place).toBeEnabled()
    expect(posts).toBe(1)
    expect(await (await page.request.get('/api/orders')).json()).toHaveLength(1)
  })

  const refusals = [
    { why: 'not enough stock', qty: '6', coupon: '', status: 409 },
    { why: 'too large a quantity', qty: '11', coupon: '', status: 400 },
    { why: 'nothing chosen', qty: '', coupon: '', status: 400 },
    { why: 'an unknown coupon', qty: '1', coupon: 'NOPE', status: 400 },
  ]
  for (const { why, qty, coupon, status } of refusals) {
    test(`shows why an order is refused: ${why}`, async ({ page }) => {
      const shop = ui(page)
      await page.getByLabel('Desk lamp').fill(qty)
      await page.getByLabel('Coupon').fill(coupon)
      const answer = page.waitForResponse((r) => r.request().method() === 'POST')
      await shop.place.click()
      const res = await answer
      expect(res.status()).toBe(status)
      await expect(shop.alert).toHaveText((await res.json()).error)
      await expect(shop.region).toBeHidden()
      await expect(shop.place).toBeEnabled()
    })
  }

  test('clears the error after a successful order', async ({ page }) => {
    const shop = ui(page)
    await shop.place.click()
    await expect(shop.alert).not.toHaveText('')
    await page.getByLabel('Desk lamp').fill('1')
    await shop.place.click()
    await expect(shop.heading).toHaveText('Order 1048 received')
    await expect(shop.alert).toHaveText('')
  })

  test('shows why a packed order cannot be cancelled', async ({ page, request }) => {
    const shop = ui(page)
    await page.getByLabel('Desk lamp').fill('1')
    await shop.place.click()
    await expect(shop.heading).toHaveText('Order 1048 received')
    expect((await request.post('/api/orders/1048/pack')).status()).toBe(200)

    const answer = page.waitForResponse((r) => r.url().endsWith('/cancel'))
    await shop.cancel.click()
    const res = await answer
    expect(res.status()).toBe(409)
    await expect(shop.alert).toHaveText((await res.json()).error)
    await expect(shop.heading).toHaveText('Order 1048 received')
  })
})

const clocks = [
  { now: '2026-03-04T22:30:00Z', timezoneId: 'America/New_York' }, // 5 March in Istanbul, 4 March for the customer
  { now: '2026-03-05T20:30:00Z', timezoneId: 'Asia/Tokyo' }, // 5 March in Istanbul, 6 March for the customer
]
for (const { now, timezoneId } of clocks) {
  test.describe(`Order day for a customer in ${timezoneId}`, () => {
    test.use({ now, timezoneId })

    test('is the day in Istanbul', async ({ page }) => {
      await page.goto('/')
      await page.getByLabel('Desk lamp').fill('1')
      await page.getByRole('button', { name: 'Place order' }).click()
      await expect(page.getByRole('region', { name: 'Order' }).getByText('Placed on 5 March', { exact: true })).toBeVisible()
    })
  })
}
```

**For the team**

I couldn't run anything here, so these tests are untested. The findings below come from reading the code.

**1. Bug: any customer can read any order.** I expect `cannot see someone else’s order` to fail, with 200 instead of 404. In `app/server.js`, ownership is only checked for `cancel`. This change should fix it:

```js
const theirs = one[2] === 'pack' || order?.customer === customer
```

**2. Security gap that remains after that fix: `pack` is open to everyone.** The rules say the warehouse calls it, but nothing checks that the caller is the warehouse. Order numbers are sequential, so any customer can pack someone else's order. That returns its contents and stops the owner from cancelling it. The warehouse needs some form of authentication. The test `the warehouse can pack any order` uses an ordinary second customer, so update it when you add that.

**3. Questions the rules don't answer**, so no test settles them:
- Should packing an already packed order succeed? It currently does.
- Should one product listed twice be refused? The server currently refuses it.
- Should a double click on `Cancel order` be harmless? From the code, the second click would probably show "can no longer be cancelled" after a successful cancel.