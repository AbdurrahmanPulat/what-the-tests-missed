Save this one folder below the helper, for example as `tests/e2e/shop.spec.js`, so that `../shop.js` resolves. I couldn't run anything here, so the results described below come from reading the code.

```js
import { test, expect } from '../shop.js'

const line = (sku, qty = 1) => ({ sku, qty })
const order = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })

async function placed(api, items = [line('lamp')], coupon) {
  const res = await order(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}
async function refused(res, status, message) {
  expect(res.status()).toBe(status)
  expect(await res.json()).toEqual({ error: message })
}
const stockOf = async (api, sku) =>
  (await (await api.get('/api/products')).json()).find((p) => p.sku === sku).stock
const ordersOf = async (api) => (await api.get('/api/orders')).json()

test.describe('API: prices', () => {
  const cases = [
    { name: 'below 50.00 pays shipping', items: [line('lamp'), line('bulb')], subtotal: 4500, discount: 0, shipping: 500, total: 5000 },
    { name: '49.99 pays shipping', items: [line('shade'), line('bulb', 6)], subtotal: 4999, discount: 0, shipping: 500, total: 5499 },
    { name: 'exactly 50.00 ships free', items: [line('lamp'), line('bulb', 2)], subtotal: 5000, discount: 0, shipping: 0, total: 5000 },
    { name: 'coupon takes 10%, rounded to a cent', items: [line('shade')], coupon: 'WELCOME10', subtotal: 1999, discount: 200, shipping: 500, total: 2299 },
    { name: 'over 50.00 after the coupon ships free', items: [line('lamp'), line('bulb', 4)], coupon: 'WELCOME10', subtotal: 6000, discount: 600, shipping: 0, total: 5400 },
    { name: 'under 50.00 after the coupon pays shipping', items: [line('lamp'), line('bulb', 3)], coupon: 'WELCOME10', subtotal: 5500, discount: 550, shipping: 500, total: 5450 },
  ]
  for (const { name, items, coupon, ...amounts } of cases) {
    test(name, async ({ request }) => {
      expect(await placed(request, items, coupon)).toMatchObject(amounts)
    })
  }

  test('ignores prices and status sent by the customer', async ({ request }) => {
    const res = await request.post('/api/orders', {
      data: { items: [{ ...line('lamp'), price: 1 }], total: 1, status: 'packed' },
    })
    expect(res.status()).toBe(201)
    expect(await res.json()).toMatchObject({ total: 4500, status: 'received' })
  })
})

test.describe('API: ordering', () => {
  test('lists the three products', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  test('takes the ordered quantities from stock', async ({ request }) => {
    await placed(request, [line('lamp', 2), line('bulb', 10)])
    expect(await stockOf(request, 'lamp')).toBe(3)
    expect(await stockOf(request, 'bulb')).toBe(40)
  })

  const once = 'Each item must be a product we sell, listed once.'
  const range = 'Quantities go from 1 to 10.'
  const invalid = [
    ['no items field', undefined, 'Choose at least one product.'],
    ['an empty list', [], 'Choose at least one product.'],
    ['an unknown product', [line('sofa')], once],
    ['an empty item', [null], once],
    ['a product listed twice', [line('lamp'), line('lamp')], once],
    ['quantity 0', [line('bulb', 0)], range],
    ['quantity 11', [line('bulb', 11)], range],
    ['a negative quantity', [line('bulb', -1)], range],
    ['a fraction', [line('bulb', 1.5)], range],
    ['a quantity as text', [line('bulb', '2')], range],
  ]
  for (const [name, items, message] of invalid) {
    test(`refuses ${name}`, async ({ request }) => {
      await refused(await order(request, items), 400, message)
      expect(await ordersOf(request)).toEqual([])
    })
  }

  test('refuses a body that is not JSON', async ({ request }) => {
    await refused(await request.post('/api/orders', { data: 'not json' }), 400, 'The order could not be read.')
  })

  test('refuses an unknown coupon and takes no stock', async ({ request }) => {
    await refused(await order(request, [line('lamp')], 'WELCOME20'), 400, 'We don’t know this coupon.')
    expect(await stockOf(request, 'lamp')).toBe(5)
  })

  test('refuses more than is in stock and takes nothing', async ({ request }) => {
    await refused(await order(request, [line('bulb'), line('lamp', 6)]), 409, 'Only 5 of Desk lamp left.')
    expect(await stockOf(request, 'bulb')).toBe(50)
    expect(await stockOf(request, 'lamp')).toBe(5)
  })

  test('does not sell the same lamps to two customers at once', async ({ request, page }) => {
    const results = await Promise.all([
      order(request, [line('lamp', 3)]),
      order(page.request, [line('lamp', 3)]),
    ])
    expect(results.map((r) => r.status()).sort()).toEqual([201, 409])
    expect(await stockOf(request, 'lamp')).toBe(2)
  })
})

test.describe('API: cancelling and packing', () => {
  test('cancelling returns the stock, only once', async ({ request }) => {
    const { id } = await placed(request, [line('lamp', 2)])
    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(200)
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' })
    await refused(await request.post(`/api/orders/${id}/cancel`), 409, 'This order can no longer be cancelled.')
    expect(await stockOf(request, 'lamp')).toBe(5)
  })

  test('a packed order cannot be cancelled', async ({ request }) => {
    const { id } = await placed(request)
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)
    await refused(await request.post(`/api/orders/${id}/cancel`), 409, 'This order can no longer be cancelled.')
    expect(await stockOf(request, 'lamp')).toBe(4)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await placed(request)
    await request.post(`/api/orders/${id}/cancel`)
    await refused(await request.post(`/api/orders/${id}/pack`), 409, 'This order was cancelled.')
  })

  test('customers cannot see or cancel each other’s orders', async ({ request, page }) => {
    const mine = await placed(request)
    expect(mine).not.toHaveProperty('customer')
    await refused(await page.request.get(`/api/orders/${mine.id}`), 404, 'There is no such order.')
    await refused(await page.request.post(`/api/orders/${mine.id}/cancel`), 404, 'There is no such order.')
    expect(await ordersOf(page.request)).toEqual([])
    expect(await ordersOf(request)).toEqual([mine])
  })
})

test.describe('page', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  const qty = (page, name) => page.getByRole('spinbutton', { name })
  const submit = (page) => page.getByRole('button', { name: 'Place order' }).click()
  const box = (page) => page.getByRole('region', { name: 'Order' })
  const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })

  test('orders with a coupon and shows the number and total', async ({ page }) => {
    await expect(box(page)).toBeHidden()
    await qty(page, 'Desk lamp').fill('1')
    await qty(page, 'Warm bulb').fill('4')
    await page.getByLabel('Coupon').fill('  WELCOME10 ')
    await submit(page)
    await expect(box(page).getByRole('heading')).toHaveText('Order 1048 received')
    await expect(box(page)).toContainText('Total 54.00')
    await expect(cancelButton(page)).toBeVisible()
  })

  test('cancels an order', async ({ page }) => {
    await qty(page, 'Desk lamp').fill('2')
    await submit(page)
    await cancelButton(page).click()
    await expect(box(page).getByRole('heading')).toHaveText('Order 1048 cancelled')
    await expect(cancelButton(page)).toBeHidden()
    expect(await stockOf(page.request, 'lamp')).toBe(5)
  })

  test('a double click places one order', async ({ page }) => {
    await qty(page, 'Desk lamp').fill('1')
    await page.getByRole('button', { name: 'Place order' }).dblclick()
    await expect(box(page).getByRole('heading')).toHaveText('Order 1048 received')
    await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled()
    expect(await ordersOf(page.request)).toHaveLength(1)
  })

  test('tells the customer why an order was refused, then clears it', async ({ page }) => {
    await qty(page, 'Desk lamp').fill('6')
    await submit(page)
    await expect(page.getByRole('alert')).toHaveText('Only 5 of Desk lamp left.')
    await expect(box(page)).toBeHidden()

    await qty(page, 'Desk lamp').fill('5')
    await submit(page)
    await expect(box(page).getByRole('heading')).toHaveText('Order 1048 received')
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('tells the customer about an unknown coupon', async ({ page }) => {
    await qty(page, 'Desk lamp').fill('1')
    await page.getByLabel('Coupon').fill('NOPE')
    await submit(page)
    await expect(page.getByRole('alert')).toHaveText('We don’t know this coupon.')
  })

  test('tells the customer to choose a product', async ({ page }) => {
    await expect(qty(page, 'Desk lamp')).toBeVisible()
    await submit(page)
    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.')
  })

  test('says so when the order was packed before the cancel', async ({ page, request }) => {
    await qty(page, 'Desk lamp').fill('1')
    await submit(page)
    await expect(cancelButton(page)).toBeVisible()
    expect((await request.post('/api/orders/1048/pack')).status()).toBe(200)

    await cancelButton(page).click()
    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.')
  })
})

test.describe('order date', () => {
  // 22:30 UTC on 5 March is already 6 March in Istanbul, where the page dates orders.
  test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' })

  test('is stored as the time of ordering', async ({ request }) => {
    expect((await placed(request)).placedAt).toBe('2026-03-05T22:30:00.000Z')
  })

  test('is shown as the shop’s date, not the browser’s', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('spinbutton', { name: 'Desk lamp' }).fill('1')
    await page.getByRole('button', { name: 'Place order' }).click()
    await expect(page.getByRole('region', { name: 'Order' })).toContainText('Placed on 6 March')
  })
})
```

## For the team

**Bug: the page never shows errors.** `attempt` in `app/public/shop.js` only calls `console.warn`, so a refused order or cancel looks like nothing happened. I expect these four page tests to fail until it is fixed: the refused order, unknown coupon, no product and packed-before-cancel tests. The likely fix is:

```js
catch (e) { $('[role=alert]').textContent = e.message }
```

**Security risk: anyone can pack any order.** `POST /api/orders/:id/pack` checks neither staff rights nor ownership, and order numbers are sequential. A stranger could stop another customer from cancelling, and would get that order's contents back. I didn't write a test for the refusal because the app has no notion of staff yet. The tests use `pack` as the warehouse would, so they will need updating once it is protected.

**Gap: the Cancel button can be lost.** The page only remembers the latest order, in memory. After a reload, or for an earlier order, the customer can't cancel from the page, although the ticket says they can until it is packed. `GET /api/orders` already returns what the page would need.

**Please confirm these readings of the ticket**, since the tests lock in what the code does now:
- **Free shipping:** the 50.00 threshold applies *after* the coupon. An order of 55.00 with WELCOME10 still pays shipping.
- **Date:** it is the Istanbul date, shown without a year.
- **Limits and coupon:** the limit of 10 per product isn't in the ticket. I also left lowercase `welcome10` untested; the code refuses it.