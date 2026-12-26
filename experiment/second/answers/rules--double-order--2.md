```js
// Save as tests/<folder>/shop.spec.js, so that '../shop.js' resolves to tests/shop.js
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

const FULL = { lamp: 5, shade: 8, bulb: 50 }

test.describe('API: products and placing orders', () => {
  test('lists the products with price in cents and stock', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('saves the order as received and takes the items out of stock', async ({ request }) => {
    const order = await placed(request, [lamp(2), bulb(3)])
    expect(order).toMatchObject({ status: 'received', items: [lamp(2), bulb(3)] })
    expect(order.id).toEqual(expect.any(Number))
    expect(Number.isNaN(Date.parse(order.placedAt))).toBe(false)

    const saved = await request.get(`/api/orders/${order.id}`)
    expect(saved.status()).toBe(200)
    expect(await saved.json()).toEqual(order)
    expect(await orders(request)).toEqual([order])
    expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 47 })
  })

  for (const qty of [1, 10]) {
    test(`accepts a quantity of ${qty}`, async ({ request }) => {
      await placed(request, [bulb(qty)])
      expect((await stock(request)).bulb).toBe(50 - qty)
    })
  }

  const invalid = {
    'no items field': {},
    'an empty list': { items: [] },
    'items that are not a list': { items: 'lamp' },
    'an empty item': { items: [null] },
    'an unknown product': { items: [bulb(1), { sku: 'sofa', qty: 1 }] },
    'the same product twice': { items: [bulb(1), bulb(1)] },
    'a quantity of 0': { items: [bulb(1), lamp(0)] },
    'a negative quantity': { items: [bulb(1), lamp(-1)] },
    'a quantity of 11': { items: [bulb(11)] },
    'a fraction': { items: [bulb(1.5)] },
    'a quantity written as text': { items: [bulb('2')] },
    'a missing quantity': { items: [{ sku: 'bulb' }] },
    'an unknown coupon': { items: [bulb(1)], coupon: 'WELCOME20' },
  }
  for (const [name, data] of Object.entries(invalid)) {
    test(`refuses ${name} with 400`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400)
      expect(await stock(request)).toEqual(FULL)
      expect(await orders(request)).toEqual([])
    })
  }

  for (const raw of ['not json', 'null']) {
    test(`refuses the body "${raw}" with 400`, async ({ request }) => {
      const res = await request.post('/api/orders', { data: Buffer.from(raw) })
      await expectRefused(res, 400)
    })
  }

  test('refuses more than the stock with 409 and takes nothing', async ({ request }) => {
    await expectRefused(await place(request, [bulb(1), lamp(6)]), 409)
    expect(await stock(request)).toEqual(FULL)
    expect(await orders(request)).toEqual([])
  })

  test('sells exactly the whole stock and then no more', async ({ request }) => {
    await placed(request, [lamp(5)])
    await expectRefused(await place(request, [lamp(1)]), 409)
    expect((await stock(request)).lamp).toBe(0)
  })

  test('gives the last item to only one of two customers', async ({ page, request }) => {
    await placed(request, [lamp(4)])
    const answers = await Promise.all([place(request, [lamp(1)]), place(page.request, [lamp(1)])])
    expect(answers.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
  })
})

test.describe('API: price', () => {
  const cases = [
    { name: 'charges shipping under 50.00', items: [lamp(1), bulb(1)], amounts: [4500, 0, 500, 5000] },
    { name: 'ships free at exactly 50.00', items: [lamp(1), bulb(2)], amounts: [5000, 0, 0, 5000] },
    { name: 'rounds the discount to a cent', items: [shade(1)], coupon: 'WELCOME10', amounts: [1999, 200, 500, 2299] },
    { name: 'judges free shipping after the discount', items: [lamp(1), bulb(3)], coupon: 'WELCOME10', amounts: [5500, 550, 500, 5450] },
    { name: 'ships free when still over 50.00 after the discount', items: [lamp(1), bulb(4)], coupon: 'WELCOME10', amounts: [6000, 600, 0, 5400] },
  ]
  for (const { name, items, coupon, amounts } of cases) {
    test(name, async ({ request }) => {
      const [subtotal, discount, shipping, total] = amounts
      expect(await placed(request, items, coupon)).toMatchObject({ subtotal, discount, shipping, total })
    })
  }
})

test.describe('API: after the order', () => {
  test('cancelling puts the items back, only once', async ({ request }) => {
    const { id } = await placed(request, [lamp(2), bulb(3)])

    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
    expect(await stock(request)).toEqual(FULL)

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect(await stock(request)).toEqual(FULL)
  })

  test('the warehouse packs any order, which can then not be cancelled', async ({ page, request }) => {
    const { id } = await placed(request, [lamp(1)])

    const res = await page.request.post(`/api/orders/${id}/pack`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'packed' })

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409)
    expect((await (await request.get(`/api/orders/${id}`)).json()).status).toBe('packed')
    expect((await stock(request)).lamp).toBe(4)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await placed(request, [lamp(1)])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)
    await expectRefused(await request.post(`/api/orders/${id}/pack`), 409)
  })

  test('another customer cannot see or cancel the order', async ({ page, request }) => {
    const { id } = await placed(request, [lamp(1)])

    expect(await orders(page.request)).toEqual([])
    await expectRefused(await page.request.get(`/api/orders/${id}`), 404)
    await expectRefused(await page.request.post(`/api/orders/${id}/cancel`), 404)

    expect((await (await request.get(`/api/orders/${id}`)).json()).status).toBe('received')
    expect((await stock(request)).lamp).toBe(4)
  })

  test('an order that does not exist is 404', async ({ request }) => {
    await expectRefused(await request.get('/api/orders/999999'), 404)
    await expectRefused(await request.post('/api/orders/999999/cancel'), 404)
    await expectRefused(await request.post('/api/orders/999999/pack'), 404)
  })
})

const confirmation = (page) => page.getByRole('region', { name: 'Order' })
const placeButton = (page) => page.getByRole('button', { name: 'Place order' })
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })

async function orderOnPage(page, quantities, coupon) {
  await page.goto('/')
  for (const [label, qty] of Object.entries(quantities)) await page.getByLabel(label).fill(String(qty))
  if (coupon) await page.getByLabel('Coupon').fill(coupon)
  await placeButton(page).click()
}

test.describe('Page', () => {
  test('has a number field for each product, a coupon field and a button', async ({ page }) => {
    await page.goto('/')
    for (const name of ['Desk lamp', 'Glass shade', 'Warm bulb']) {
      await expect(page.getByRole('spinbutton', { name })).toBeVisible()
    }
    await expect(page.getByLabel('Coupon')).toBeVisible()
    await expect(placeButton(page)).toBeVisible()
    await expect(confirmation(page)).toBeHidden()
  })

  test('confirms the order with its number and total', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1 })
    await expect(confirmation(page).getByRole('heading')).toHaveText(/^Order \d+ received$/)
    const [order] = await orders(page.request)
    await expect(confirmation(page).getByRole('heading')).toHaveText(`Order ${order.id} received`)
    await expect(confirmation(page)).toContainText('Total 45.00')
    await expect(cancelButton(page)).toBeVisible()
  })

  test('applies the coupon', async ({ page }) => {
    await orderOnPage(page, { 'Glass shade': 1 }, 'WELCOME10')
    await expect(confirmation(page)).toContainText('Total 22.99')
  })

  test('cancels the order and returns the stock', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 2 })
    await cancelButton(page).click()
    await expect(confirmation(page).getByRole('heading')).toHaveText(/^Order \d+ cancelled$/)
    await expect(cancelButton(page)).toBeHidden()
    expect((await stock(page.request)).lamp).toBe(5)
  })

  test('says why a packed order cannot be cancelled', async ({ page, request }) => {
    await orderOnPage(page, { 'Desk lamp': 1 })
    await expect(cancelButton(page)).toBeVisible()
    const [order] = await orders(page.request)
    expect((await request.post(`/api/orders/${order.id}/pack`)).status()).toBe(200)

    await cancelButton(page).click()
    await expect(page.getByRole('alert')).toContainText(/can no longer be cancelled/i)
  })

  const refusals = [
    { name: 'too little stock', quantities: { 'Desk lamp': 6 }, reason: /5 of Desk lamp/i },
    { name: 'a quantity over 10', quantities: { 'Warm bulb': 11 }, reason: /1 to 10/i },
    { name: 'an unknown coupon', quantities: { 'Warm bulb': 1 }, coupon: 'NOPE', reason: /coupon/i },
    { name: 'nothing chosen', quantities: {}, reason: /at least one/i },
  ]
  for (const { name, quantities, coupon, reason } of refusals) {
    test(`says why: ${name}`, async ({ page }) => {
      await orderOnPage(page, quantities, coupon)
      await expect(page.getByRole('alert')).toContainText(reason)
      await expect(confirmation(page)).toBeHidden()
      expect(await orders(page.request)).toEqual([])
    })
  }

  test('lets the customer correct a refused order and send it again', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 6 })
    await expect(page.getByRole('alert')).not.toBeEmpty()

    await page.getByLabel('Desk lamp').fill('5')
    await placeButton(page).click()
    await expect(confirmation(page).getByRole('heading')).toHaveText(/received$/)
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  for (const { speed, delay } of [{ speed: 'fast', delay: 0 }, { speed: 'slower', delay: 100 }]) {
    test(`a ${speed} double click on "Place order" makes one order`, async ({ page }) => {
      await page.goto('/')
      await page.getByLabel('Desk lamp').fill('1')
      const posts = []
      page.on('request', (r) => { if (r.method() === 'POST') posts.push(r) })

      await placeButton(page).dblclick({ delay })
      await expect(confirmation(page).getByRole('heading')).toHaveText(/received$/)
      // Let every request that was sent finish before counting the orders
      for (const post of posts) await (await post.response()).finished()

      expect(await orders(page.request)).toHaveLength(1)
      expect((await stock(page.request)).lamp).toBe(4)
    })
  }
})

// 22:30 UTC on 4 March is already 5 March in Istanbul
test.describe('Order day, customer west of Istanbul', () => {
  test.use({ now: '2026-03-04T22:30:00Z', timezoneId: 'America/New_York' })

  test('shows the day in Istanbul', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1 })
    await expect(confirmation(page)).toContainText('Placed on 5 March')
  })
})

// 20:00 UTC on 5 March is already 6 March in Tokyo
test.describe('Order day, customer east of Istanbul', () => {
  test.use({ now: '2026-03-05T20:00:00Z', timezoneId: 'Asia/Tokyo' })

  test('shows the day in Istanbul', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1 })
    await expect(confirmation(page)).toContainText('Placed on 5 March')
  })
})
```

**For the team**

I haven't run these tests. The expectations come from the rules and from reading the code.

- **Bug: double-clicking "Place order" should make two orders.** I expect both double-click tests to fail. `app/public/shop.js` sets `button.disabled = false` after an order but never sets it to `true`.
- **Disabling the button may not be enough.** If the server answers between the two clicks, the button is enabled again and the second click orders again. The slower double-click test is there to catch this. One option is to also ignore clicks where `event.detail > 1`.
- **Where the file goes:** the import `../shop.js` means it has to be one folder below `tests/`. Check that your Playwright config picks it up there.
- **Not covered:**
  - The rules don't say what packing an already packed order should do. The code answers 200.
  - With the current prices, no basket comes to exactly 50.00 after the discount, so that boundary is only tested without a coupon.