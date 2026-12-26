```js
import { test, expect } from '../shop.js'

const lamp = (qty = 1) => ({ sku: 'lamp', qty })
const shade = (qty = 1) => ({ sku: 'shade', qty })
const bulb = (qty = 1) => ({ sku: 'bulb', qty })

const order = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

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

async function expectRefused(res, status, message) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: message })
}

const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 }

test.describe('API: prices', () => {
  const cases = [
    { name: 'charges shipping below 50.00', items: [shade(2), bulb(2)], subtotal: 4998, discount: 0, shipping: 500, total: 5498 },
    { name: 'ships free at exactly 50.00', items: [lamp(), bulb(2)], subtotal: 5000, discount: 0, shipping: 0, total: 5000 },
    { name: 'ships free above 50.00', items: [lamp(2)], subtotal: 8000, discount: 0, shipping: 0, total: 8000 },
    { name: 'takes 10% off and still charges shipping', items: [lamp()], coupon: 'WELCOME10', subtotal: 4000, discount: 400, shipping: 500, total: 4100 },
    { name: 'takes 10% off and ships free', items: [lamp(2)], coupon: 'WELCOME10', subtotal: 8000, discount: 800, shipping: 0, total: 7200 },
    { name: 'rounds the discount to a whole cent', items: [shade()], coupon: 'WELCOME10', subtotal: 1999, discount: 200, shipping: 500, total: 2299 },
  ]
  for (const { name, items, coupon, ...amounts } of cases) {
    test(name, async ({ request }) => {
      expect(await placed(request, items, coupon)).toMatchObject(amounts)
    })
  }

  test('ignores prices sent by the customer', async ({ request }) => {
    const res = await request.post('/api/orders', {
      data: { items: [{ ...lamp(), price: 1 }], total: 1, discount: 3999 },
    })
    expect(res.status()).toBe(201)
    expect(await res.json()).toMatchObject({ subtotal: 4000, discount: 0, total: 4500 })
  })
})

test.describe('API: ordering', () => {
  test('returns the order, takes the stock and keeps the customer id private', async ({ request }) => {
    const made = await placed(request, [lamp(), shade(2), bulb(3)])
    expect(made).toMatchObject({ status: 'received', items: [lamp(), shade(2), bulb(3)] })
    expect(made.id).toEqual(expect.any(Number))
    expect(made).not.toHaveProperty('customer')
    expect(await myOrders(request)).toEqual([made])
    expect(await stock(request)).toEqual({ lamp: 4, shade: 6, bulb: 47 })
  })

  test('accepts 10 of one product', async ({ request }) => {
    await placed(request, [bulb(10)])
  })

  for (const qty of [0, -1, 11, 1.5, '2', null]) {
    test(`refuses quantity ${JSON.stringify(qty)}`, async ({ request }) => {
      await expectRefused(await order(request, [bulb(qty)]), 400, 'Quantities go from 1 to 10.')
      expect(await stock(request)).toEqual(FULL_STOCK)
    })
  }

  const badItems = [
    ['an unknown product', [{ sku: 'sofa', qty: 1 }]],
    ['a product listed twice', [lamp(), lamp()]],
    ['an empty item', [null]],
  ]
  for (const [name, items] of badItems) {
    test(`refuses ${name}`, async ({ request }) => {
      await expectRefused(await order(request, items), 400, 'Each item must be a product we sell, listed once.')
      expect(await stock(request)).toEqual(FULL_STOCK)
    })
  }

  for (const items of [[], undefined, 'lamp']) {
    test(`refuses items = ${JSON.stringify(items)}`, async ({ request }) => {
      await expectRefused(await order(request, items), 400, 'Choose at least one product.')
    })
  }

  test('refuses a body that is not JSON', async ({ request }) => {
    const res = await request.post('/api/orders', { data: Buffer.from('{oops') })
    await expectRefused(res, 400, 'The order could not be read.')
  })

  test('refuses an unknown coupon without taking stock', async ({ request }) => {
    await expectRefused(await order(request, [lamp()], 'WELCOME20'), 400, 'We don’t know this coupon.')
    expect(await stock(request)).toEqual(FULL_STOCK)
    expect(await myOrders(request)).toEqual([])
  })

  test('takes nothing when one item is short of stock', async ({ request }) => {
    await expectRefused(await order(request, [bulb(2), lamp(6)]), 409, 'Only 5 of Desk lamp left.')
    expect(await stock(request)).toEqual(FULL_STOCK)
    expect(await myOrders(request)).toEqual([])
  })

  test('does not oversell when two customers order at once', async ({ request, page }) => {
    const responses = await Promise.all([order(request, [lamp(3)]), order(page.request, [lamp(3)])])
    expect(responses.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(2)
  })

  test('gives orders placed at once different numbers', async ({ request, page }) => {
    const [a, b] = await Promise.all([placed(request, [bulb()]), placed(page.request, [bulb()])])
    expect(a.id).not.toBe(b.id)
  })
})

test.describe('API: cancelling and packing', () => {
  test('cancelling puts the stock back, only once', async ({ request }) => {
    const { id } = await placed(request, [lamp(2), bulb(3)])
    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
    expect(await stock(request)).toEqual(FULL_STOCK)

    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409, 'This order can no longer be cancelled.')
    expect(await stock(request)).toEqual(FULL_STOCK)
  })

  test('a packed order cannot be cancelled', async ({ request }) => {
    const { id } = await placed(request, [lamp()])
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)
    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409, 'This order can no longer be cancelled.')
    expect(await myOrders(request)).toMatchObject([{ id, status: 'packed' }])
    expect((await stock(request)).lamp).toBe(4)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await placed(request, [lamp()])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)
    await expectRefused(await request.post(`/api/orders/${id}/pack`), 409, 'This order was cancelled.')
  })

  test('another customer cannot cancel the order', async ({ request, page }) => {
    const { id } = await placed(request, [lamp()])
    await expectRefused(await page.request.post(`/api/orders/${id}/cancel`), 404, 'There is no such order.')
    expect(await myOrders(request)).toMatchObject([{ id, status: 'received' }])
    expect((await stock(request)).lamp).toBe(4)
  })

  test('another customer does not see the order in their list', async ({ request, page }) => {
    await placed(request, [lamp()])
    expect(await myOrders(page.request)).toEqual([])
  })

  test('another customer cannot read the order by its number', async ({ request, page }) => {
    const { id } = await placed(request, [lamp()])
    expect((await page.request.get(`/api/orders/${id}`)).status()).toBe(404)
  })

  test('a customer can read their own order', async ({ request }) => {
    const made = await placed(request, [lamp()])
    const res = await request.get(`/api/orders/${made.id}`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual(made)
  })

  test('an order that does not exist is not found', async ({ request }) => {
    await expectRefused(await request.post('/api/orders/9999/cancel'), 404, 'There is no such order.')
  })
})

test.describe('page', () => {
  // The browser's time zone differs from the shop's, so the date must not depend on it.
  test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' })

  const summary = (page) => page.getByRole('region', { name: 'Order' })
  const place = (page) => page.getByRole('button', { name: 'Place order' })
  const cancel = (page) => page.getByRole('button', { name: 'Cancel order' })

  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('orders all three products and shows number, total and date', async ({ page }) => {
    await expect(summary(page)).toBeHidden()
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByLabel('Glass shade').fill('2')
    await page.getByLabel('Warm bulb').fill('3')
    await place(page).click()

    await expect(summary(page).getByRole('heading')).toHaveText(/^Order \d+ received$/)
    const [made] = await myOrders(page.request)
    await expect(summary(page).getByRole('heading')).toHaveText(`Order ${made.id} received`)
    await expect(summary(page)).toContainText('Total 94.98')
    await expect(summary(page).locator('time')).toHaveText('Placed on 6 March')
    expect(made.items).toEqual([lamp(1), shade(2), bulb(3)])
  })

  test('applies the coupon, ignoring spaces around it', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByLabel('Coupon').fill('  WELCOME10 ')
    await place(page).click()
    await expect(summary(page)).toContainText('Total 41.00')
  })

  test('shows a refusal and clears it after a good order', async ({ page }) => {
    await place(page).click()
    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.')
    await expect(summary(page)).toBeHidden()

    await page.getByLabel('Desk lamp').fill('1')
    await place(page).click()
    await expect(summary(page)).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('a double click places one order', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await place(page).dblclick()
    await expect(summary(page)).toBeVisible()
    await expect(place(page)).toBeEnabled()
    expect(await myOrders(page.request)).toHaveLength(1)
  })

  test('cancels an order', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await place(page).click()
    await cancel(page).click()

    await expect(summary(page).getByRole('heading')).toHaveText(/^Order \d+ cancelled$/)
    await expect(cancel(page)).toBeHidden()
    expect((await stock(page.request)).lamp).toBe(5)
  })

  test('says so when the order was packed before the click on cancel', async ({ page, request }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await place(page).click()
    await expect(summary(page)).toBeVisible()
    const [{ id }] = await myOrders(page.request)
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)

    await cancel(page).click()
    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.')
    expect(await myOrders(page.request)).toMatchObject([{ id, status: 'packed' }])
  })
})
```

I haven't run these tests. The expectations come from reading the code.

**Expected failure: `another customer cannot read the order by its number`.** `GET /api/orders/:id` doesn't check who is asking, and order numbers are sequential. Anyone can read other people's orders, including items, totals and dates. I left the test failing rather than writing it to accept this. The fix is to apply the ownership check to GET as well as cancel.

**Needs attention, not tested**
- **Packing is open to anyone.** `POST /api/orders/:id/pack` has no staff check, so any visitor can pack any order and stop its owner from cancelling it. The tests use this endpoint as if they were staff, so they will need updating once it is protected.
- **Cancelling from the page is limited.** After a reload, or after placing a second order, the page offers no way to cancel the earlier one, even if it isn't packed. That may not meet "cancel until the order is packed".

**Questions for the ticket owner**
- **Does "free from 50.00" mean before or after the coupon?** The code uses the amount after the discount. A 50.00 basket with WELCOME10 therefore pays 5.00 shipping, for a total of 50.00. I didn't assert this case either way.
- **Should `welcome10` work?** The coupon is currently case-sensitive.
- **Is Istanbul time intended for the order date?** I assumed it is the shop's time zone, and the page tests expect it.

**Minor:** `/?anything`, such as a link with tracking parameters, returns "Nothing here." instead of the shop.