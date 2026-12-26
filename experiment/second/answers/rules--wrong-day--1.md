```js
import { test, expect } from '../shop.js'

const line = (sku, qty = 1) => ({ sku, qty })
const place = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function placed(api, items, coupon) {
  const res = await place(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}
const stock = async (api) =>
  Object.fromEntries((await (await api.get('/api/products')).json()).map((p) => [p.sku, p.stock]))
const orders = async (api) => (await api.get('/api/orders')).json()

async function refused(res, status) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: expect.stringMatching(/\S/) })
}

const FULL = { lamp: 5, shade: 8, bulb: 50 }

test.describe('API: products and placing an order', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })

  test('lists the products with price in cents and stock', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('answers with the whole order, saves it and takes the stock', async ({ request }) => {
    const items = [line('lamp', 2), line('bulb', 3)]
    const order = await placed(request, items)

    // toEqual also makes sure the secret customer id is not in the answer
    expect(order).toEqual({
      id: expect.any(Number), status: 'received', placedAt: '2026-03-05T10:00:00.000Z',
      items, subtotal: 9500, discount: 0, shipping: 0, total: 9500,
    })
    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toEqual(order)
    expect(await orders(request)).toEqual([order])
    expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
  })

  test('gives each order its own number', async ({ request }) => {
    const first = await placed(request, [line('bulb')])
    const second = await placed(request, [line('bulb')])
    expect(second.id).not.toBe(first.id)
  })

  test('accepts the largest quantity, 10', async ({ request }) => {
    await placed(request, [line('bulb', 10)])
    expect((await stock(request)).bulb).toBe(40)
  })

  test('sells exactly what is in stock', async ({ request }) => {
    await placed(request, [line('lamp', 5)])
    expect((await stock(request)).lamp).toBe(0)
    await refused(await place(request, [line('lamp')]), 409)
  })
})

test.describe('API: price', () => {
  const cases = [
    { name: 'shipping is added below 50.00', items: [line('lamp')], expected: [4000, 0, 500, 4500] },
    { name: 'shipping is added at 49.99', items: [line('shade'), line('bulb', 6)], expected: [4999, 0, 500, 5499] },
    { name: 'shipping is free at exactly 50.00', items: [line('bulb', 10)], expected: [5000, 0, 0, 5000] },
    { name: 'the discount is rounded to the cent', items: [line('shade')], coupon: 'WELCOME10', expected: [1999, 200, 500, 2299] },
    { name: 'free shipping is judged after the discount', items: [line('lamp'), line('bulb', 3)], coupon: 'WELCOME10', expected: [5500, 550, 500, 5450] },
    { name: 'shipping stays free above 50.00 after the discount', items: [line('lamp'), line('bulb', 4)], coupon: 'WELCOME10', expected: [6000, 600, 0, 5400] },
  ]
  for (const { name, items, coupon, expected } of cases) {
    test(name, async ({ request }) => {
      const { subtotal, discount, shipping, total } = await placed(request, items, coupon)
      expect([subtotal, discount, shipping, total]).toEqual(expected)
    })
  }
})

test.describe('API: refused orders', () => {
  const invalid = {
    'no items field': {},
    'an empty list': { items: [] },
    'items that are not a list': { items: 'lamp' },
    'an empty item': { items: [null] },
    'an unknown product': { items: [line('sofa')] },
    'a quantity of 0': { items: [line('bulb', 0)] },
    'a negative quantity': { items: [line('bulb', -1)] },
    'a quantity of 11': { items: [line('bulb', 11)] },
    'a fraction': { items: [line('bulb', 1.5)] },
    'a quantity as text': { items: [line('bulb', '2')] },
    'a missing quantity': { items: [{ sku: 'bulb' }] },
    'one bad item among good ones': { items: [line('lamp'), line('bulb', 11)] },
    'an unknown coupon': { items: [line('lamp')], coupon: 'FREE100' },
  }
  const raw = { 'a body that is not JSON': 'not json', 'a body that is null': 'null' }

  for (const [name, data] of [...Object.entries(invalid), ...Object.entries(raw)]) {
    test(`400 for ${name}`, async ({ request }) => {
      await refused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(FULL)
      expect(await orders(request)).toEqual([])
    })
  }

  test('409 for more than the stock, and no line of the order is taken', async ({ request }) => {
    await refused(await place(request, [line('bulb', 2), line('lamp', 6)]), 409)
    expect(await stock(request)).toEqual(FULL)
    expect(await orders(request)).toEqual([])
  })

  test('only one of two customers gets the last item', async ({ request, page }) => {
    await placed(request, [line('lamp', 4)])

    const answers = await Promise.all([
      place(request, [line('lamp')]),
      place(page.request, [line('lamp')]),
    ])

    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
    // the first order of 4, plus exactly one of the two
    expect([...(await orders(request)), ...(await orders(page.request))]).toHaveLength(2)
  })
})

test.describe('API: after the order', () => {
  test('cancelling puts the items back in stock', async ({ request }) => {
    const order = await placed(request, [line('lamp', 2), line('shade')])

    const res = await request.post(`/api/orders/${order.id}/cancel`)

    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual({ ...order, status: 'cancelled' })
    expect(await stock(request)).toEqual(FULL)
  })

  test('cancelling twice is refused and returns the stock only once', async ({ request }) => {
    await placed(request, [line('lamp')])
    const order = await placed(request, [line('lamp', 2)])
    await request.post(`/api/orders/${order.id}/cancel`)

    await refused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect((await stock(request)).lamp).toBe(4)
  })

  test('the warehouse packs a customer’s order, which then cannot be cancelled', async ({ request, page }) => {
    const order = await placed(request, [line('lamp')])

    const res = await page.request.post(`/api/orders/${order.id}/pack`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual({ ...order, status: 'packed' })

    await refused(await request.post(`/api/orders/${order.id}/cancel`), 409)
    expect((await (await request.get(`/api/orders/${order.id}`)).json()).status).toBe('packed')
    expect((await stock(request)).lamp).toBe(4)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const order = await placed(request, [line('lamp')])
    await request.post(`/api/orders/${order.id}/cancel`)

    await refused(await request.post(`/api/orders/${order.id}/pack`), 409)
    expect((await (await request.get(`/api/orders/${order.id}`)).json()).status).toBe('cancelled')
  })

  test('another customer can neither see nor cancel an order', async ({ request, page }) => {
    const order = await placed(request, [line('lamp')])

    expect(await orders(page.request)).toEqual([])
    await refused(await page.request.get(`/api/orders/${order.id}`), 404)
    await refused(await page.request.post(`/api/orders/${order.id}/cancel`), 404)

    expect(await orders(request)).toEqual([order])
    expect((await stock(request)).lamp).toBe(4)
  })

  test('404 for an order that does not exist', async ({ request }) => {
    await refused(await request.get('/api/orders/999999'), 404)
    await refused(await request.post('/api/orders/999999/pack'), 404)
    await refused(await request.post('/api/orders/999999/cancel'), 404)
  })

  test('the customer cookie is kept from scripts and not replaced', async ({ request }) => {
    const first = await request.get('/api/products')
    expect(first.headers()['set-cookie']).toMatch(/^customer=.+HttpOnly/)
    const second = await request.get('/api/products')
    expect(second.headers()['set-cookie']).toBeUndefined()
  })
})

test.describe('Page', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })

  const region = (page) => page.getByRole('region', { name: 'Order' })
  const submit = (page) => page.getByRole('button', { name: 'Place order' })
  const cancel = (page) => page.getByRole('button', { name: 'Cancel order' })

  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await expect(page.getByLabel('Warm bulb')).toBeVisible()
  })

  test('has a number field per product, a coupon field and no order yet', async ({ page }) => {
    for (const name of ['Desk lamp', 'Glass shade', 'Warm bulb']) {
      await expect(page.getByRole('spinbutton', { name })).toBeVisible()
    }
    await expect(page.getByLabel('Coupon')).toBeVisible()
    await expect(submit(page)).toBeEnabled()
    await expect(region(page)).toBeHidden()
  })

  test('shows the confirmation', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await submit(page).click()

    await expect(region(page).getByRole('heading')).toHaveText(/^Order \d+ received$/)
    const [order] = await orders(page.request)
    await expect(region(page).getByRole('heading')).toHaveText(`Order ${order.id} received`)
    await expect(region(page).getByText('Total 45.00', { exact: true })).toBeVisible()
    await expect(region(page).getByText('Placed on 5 March', { exact: true })).toBeVisible()
    await expect(cancel(page)).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('applies the coupon', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByLabel('Coupon').fill('WELCOME10')
    await submit(page).click()

    await expect(region(page).getByText('Total 41.00', { exact: true })).toBeVisible()
  })

  test('a double click makes one order', async ({ page }) => {
    let posts = 0
    page.on('request', (r) => { if (r.method() === 'POST') posts++ })
    await page.getByLabel('Desk lamp').fill('1')

    await submit(page).dblclick()

    await expect(region(page).getByRole('heading')).toHaveText(/received$/)
    await expect(submit(page)).toBeEnabled()
    expect(posts).toBe(1)
    expect(await orders(page.request)).toHaveLength(1)
    expect((await stock(page.request)).lamp).toBe(4)
  })

  test('cancels an order and returns the stock', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('2')
    await submit(page).click()

    await cancel(page).click()

    await expect(region(page).getByRole('heading')).toHaveText(/^Order \d+ cancelled$/)
    await expect(cancel(page)).toBeHidden()
    expect((await stock(page.request)).lamp).toBe(5)
  })

  const refusals = [
    { name: 'no product chosen', fields: {}, why: /product/i },
    { name: 'a quantity of 11', fields: { 'Warm bulb': '11' }, why: /1 to 10/ },
    { name: 'too little stock', fields: { 'Desk lamp': '6' }, why: /5.*Desk lamp/ },
    { name: 'an unknown coupon', fields: { 'Desk lamp': '1', Coupon: 'NOPE' }, why: /coupon/i },
  ]
  for (const { name, fields, why } of refusals) {
    test(`says why it refuses ${name}`, async ({ page }) => {
      for (const [label, value] of Object.entries(fields)) await page.getByLabel(label).fill(value)

      await submit(page).click()

      await expect(page.getByRole('alert')).toHaveText(why)
      await expect(region(page)).toBeHidden()
      await expect(submit(page)).toBeEnabled()
      expect(await orders(page.request)).toEqual([])
    })
  }

  test('clears the error after a successful order', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('6')
    await submit(page).click()
    await expect(page.getByRole('alert')).not.toBeEmpty()

    await page.getByLabel('Desk lamp').fill('1')
    await submit(page).click()

    await expect(region(page)).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('says why a packed order cannot be cancelled', async ({ page, request }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await submit(page).click()
    await expect(region(page)).toBeVisible()
    const [order] = await orders(page.request)
    expect((await request.post(`/api/orders/${order.id}/pack`)).status()).toBe(200)

    await cancel(page).click()

    await expect(page.getByRole('alert')).toHaveText(/no longer be cancelled/i)
    expect((await stock(page.request)).lamp).toBe(4)
  })
})

test.describe('Page: the day of the order is the day in Istanbul', () => {
  const moments = [
    { now: '2026-03-05T20:59:00Z', day: '5 March' },
    { now: '2026-03-05T21:00:00Z', day: '6 March' },
    { now: '2026-12-31T22:30:00Z', day: '1 January' },
  ]
  for (const timezoneId of ['Europe/Istanbul', 'America/Los_Angeles', 'Asia/Tokyo']) {
    for (const { now, day } of moments) {
      test.describe(`${now}, customer in ${timezoneId}`, () => {
        test.use({ now, timezoneId })

        test(`shows ${day}`, async ({ page }) => {
          await page.goto('/')
          await page.getByLabel('Desk lamp').fill('1')
          await page.getByRole('button', { name: 'Place order' }).click()

          await expect(page.getByRole('region', { name: 'Order' }).getByText(`Placed on ${day}`, { exact: true })).toBeVisible()
        })
      })
    }
  }
})
```

I couldn't run anything here, so these results come from reading the code. Save the file one folder below `tests/` (for example `tests/e2e/shop.spec.js`) so that `../shop.js` resolves.

**Expected failures: a real bug**
- The 21:00 and 22:30 UTC date tests should fail in all three customer time zones (6 tests).
- `app/public/shop.js` formats the date with `timeZone: 'UTC'`, so orders placed between 00:00 and 03:00 in Istanbul show the previous day.
- The fix is `timeZone: 'Europe/Istanbul'`. I expect the other tests to pass.

**Worth a decision, not asserted as a failure**
- **Anyone can pack any order.** `/pack` has no check that the caller is the warehouse. Order numbers are sequential, so a customer can pack a stranger's order, which returns its contents and stops the owner cancelling it. This conflicts with "customers only see their own orders". The tests rely only on the warehouse being able to pack.
- **The cookie isn't set on the very first request.** `/` and `/shop.js` are served before the cookie code, so it is first set on the first API call. The rules say "first request". I saw no effect on the page, which makes one API call on load.
- **Half cents are ambiguous.** Five shades with `WELCOME10` give a discount of 999.5 cents. Rounding the discount gives a total of 89.95 (what the code does); rounding the discounted price gives 89.96. Please say which is intended, then add that case.

**Not covered by the rules, so not tested:** the same product listed twice (the code refuses it), packing an already packed order (the code allows it), and lowercase coupon codes (the code refuses them).