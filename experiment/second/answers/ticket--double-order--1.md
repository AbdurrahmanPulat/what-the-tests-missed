```js
import { test, expect } from '../shop.js'

const LAMP = 'lamp', SHADE = 'shade', BULB = 'bulb'
const item = (sku, qty = 1) => ({ sku, qty })

const post = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })
async function place(api, items, coupon) {
  const res = await post(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}
const orders = async (api) => (await api.get('/api/orders')).json()
const stock = async (api, sku) => (await (await api.get('/api/products')).json()).find((p) => p.sku === sku).stock

const field = (page, name) => page.getByLabel(name)
const placeButton = (page) => page.getByRole('button', { name: 'Place order' })
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })
const orderBox = (page) => page.getByRole('region', { name: 'Order' })
const heading = (page, name) => page.getByRole('heading', { name })

test.describe('API: products and prices', () => {
  test('lists lamps, shades and bulbs', async ({ request }) => {
    const res = await request.get('/api/products')
    expect(res.status()).toBe(200)
    expect(await res.json()).toEqual([
      { sku: LAMP, name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: SHADE, name: 'Glass shade', price: 1999, stock: 8 },
      { sku: BULB, name: 'Warm bulb', price: 500, stock: 50 },
    ])
  })

  // All amounts are in cents.
  const sums = [
    { title: 'just under 50.00 pays shipping', items: [item(SHADE, 2), item(BULB, 2)], expected: { subtotal: 4998, discount: 0, shipping: 500, total: 5498 } },
    { title: 'exactly 50.00 ships free', items: [item(LAMP), item(BULB, 2)], expected: { subtotal: 5000, discount: 0, shipping: 0, total: 5000 } },
    { title: 'the coupon takes 10% off and rounds to a cent', items: [item(SHADE)], coupon: 'WELCOME10', expected: { subtotal: 1999, discount: 200, shipping: 500, total: 2299 } },
    { title: 'the coupon gives no discount on shipping and keeps it free above 50.00', items: [item(LAMP, 2)], coupon: 'WELCOME10', expected: { subtotal: 8000, discount: 800, shipping: 0, total: 7200 } },
    // Follows the current code: the 50.00 limit applies after the discount. The ticket does not say.
    { title: 'the coupon can bring an order below free shipping', items: [item(LAMP), item(BULB, 2)], coupon: 'WELCOME10', expected: { subtotal: 5000, discount: 500, shipping: 500, total: 5000 } },
  ]
  for (const { title, items, coupon, expected } of sums) {
    test(title, async ({ request }) => {
      expect(await place(request, items, coupon)).toMatchObject(expected)
    })
  }
})

test.describe('API: placing orders', () => {
  test.use({ now: '2026-03-05T10:00:00Z' })

  test('returns the order, saves it and takes the stock', async ({ request }) => {
    const order = await place(request, [item(LAMP, 2), item(BULB, 3)])
    expect(order).toMatchObject({ id: 1048, status: 'received', placedAt: '2026-03-05T10:00:00.000Z', items: [item(LAMP, 2), item(BULB, 3)] })
    expect(order).not.toHaveProperty('customer')
    expect(await orders(request)).toEqual([order])
    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toEqual(order)
    expect(await stock(request, LAMP)).toBe(3)
    expect(await stock(request, BULB)).toBe(47)
  })

  test('accepts 10 of one product', async ({ request }) => {
    await place(request, [item(BULB, 10)])
  })

  const badQuantity = 'Quantities go from 1 to 10.'
  const badItem = 'Each item must be a product we sell, listed once.'
  const noItems = 'Choose at least one product.'
  const refused = [
    { title: 'no items', data: { items: [] }, error: noItems },
    { title: 'missing items', data: {}, error: noItems },
    { title: 'a null body', data: 'null', error: noItems },
    { title: 'a body that is not JSON', data: 'not json', error: 'The order could not be read.' },
    { title: 'an unknown product', data: { items: [item('sofa')] }, error: badItem },
    { title: 'a product listed twice', data: { items: [item(BULB), item(BULB)] }, error: badItem },
    { title: 'a null item', data: { items: [null] }, error: badItem },
    ...[0, -1, 1.5, 11, '2'].map((qty) => ({ title: `quantity ${JSON.stringify(qty)}`, data: { items: [item(BULB, qty)] }, error: badQuantity })),
    { title: 'an unknown coupon', data: { items: [item(BULB)], coupon: 'FREE100' }, error: 'We don’t know this coupon.' },
  ]
  for (const { title, data, error } of refused) {
    test(`refuses ${title}`, async ({ request }) => {
      const res = await request.post('/api/orders', { data })
      expect(res.status()).toBe(400)
      expect(await res.json()).toEqual({ error })
      expect(await orders(request)).toEqual([])
      expect(await stock(request, BULB)).toBe(50)
    })
  }

  test('refuses the whole order when one product runs short', async ({ request }) => {
    const res = await post(request, [item(SHADE), item(LAMP, 6)])
    expect(res.status()).toBe(409)
    expect(await res.json()).toEqual({ error: 'Only 5 of Desk lamp left.' })
    expect(await stock(request, SHADE)).toBe(8)
    expect(await stock(request, LAMP)).toBe(5)
  })

  test('does not sell the same lamps to two customers at once', async ({ page, request }) => {
    const results = await Promise.all([post(request, [item(LAMP, 5)]), post(page.request, [item(LAMP, 5)])])
    expect(results.map((r) => r.status()).sort()).toEqual([201, 409])
    expect(await stock(request, LAMP)).toBe(0)
  })
})

test.describe('API: cancelling and privacy', () => {
  test('cancels a received order once and returns the stock once', async ({ request }) => {
    const { id } = await place(request, [item(LAMP, 2)])
    const first = await request.post(`/api/orders/${id}/cancel`)
    expect(first.status()).toBe(200)
    expect(await first.json()).toMatchObject({ id, status: 'cancelled' })
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(409)
    expect(await stock(request, LAMP)).toBe(5)
  })

  test('cannot cancel a packed order', async ({ request }) => {
    const { id } = await place(request, [item(LAMP, 2)])
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)
    const res = await request.post(`/api/orders/${id}/cancel`)
    expect(res.status()).toBe(409)
    expect(await res.json()).toEqual({ error: 'This order can no longer be cancelled.' })
    expect(await stock(request, LAMP)).toBe(3)
  })

  test('cannot pack a cancelled order', async ({ request }) => {
    const { id } = await place(request, [item(BULB)])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(409)
  })

  test('hides an order from other customers', async ({ page, request }) => {
    const { id } = await place(request, [item(BULB)])
    expect(await orders(page.request)).toEqual([])
    expect((await page.request.get(`/api/orders/${id}`)).status()).toBe(404)
    expect((await page.request.post(`/api/orders/${id}/cancel`)).status()).toBe(404)
    expect((await orders(request))[0].status).toBe('received')
  })

  test('does not let another customer pack an order', async ({ page, request }) => {
    const { id } = await place(request, [item(BULB)])
    const res = await page.request.post(`/api/orders/${id}/pack`)
    expect([401, 403, 404]).toContain(res.status())
    expect((await orders(request))[0].status).toBe('received')
  })
})

test.describe('page', () => {
  // 22:30 UTC on 5 March is already 6 March in Istanbul, and still 5 March in New York.
  test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' })

  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('shows the order number, total and shop date after ordering', async ({ page }) => {
    await field(page, 'Desk lamp').fill('1')
    await field(page, 'Glass shade').fill('1')
    await placeButton(page).click()
    await expect(heading(page, 'Order 1048 received')).toBeVisible()
    await expect(orderBox(page).getByText('Total 59.99', { exact: true })).toBeVisible()
    await expect(orderBox(page).getByText('Placed on 6 March', { exact: true })).toBeVisible()
    expect(await orders(page.request)).toMatchObject([{ items: [item(LAMP), item(SHADE)] }])
  })

  test('orders bulbs with the coupon, ignoring spaces around it', async ({ page }) => {
    await field(page, 'Warm bulb').fill('4')
    await field(page, 'Coupon').fill('  WELCOME10 ')
    await placeButton(page).click()
    // 20.00 - 2.00 + 5.00 shipping
    await expect(orderBox(page).getByText('Total 23.00', { exact: true })).toBeVisible()
  })

  test('shows why an order was refused and clears the message on success', async ({ page }) => {
    await field(page, 'Desk lamp').fill('1')
    await field(page, 'Coupon').fill('NOPE')
    await placeButton(page).click()
    await expect(page.getByRole('alert')).toHaveText('We don’t know this coupon.')
    await expect(orderBox(page)).toBeHidden()

    await field(page, 'Coupon').fill('')
    await placeButton(page).click()
    await expect(heading(page, 'Order 1048 received')).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('asks for a product when nothing is chosen', async ({ page }) => {
    await expect(field(page, 'Desk lamp')).toBeVisible()
    await placeButton(page).click()
    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.')
  })

  test('says how many are left when stock is short', async ({ page }) => {
    await field(page, 'Desk lamp').fill('6')
    await placeButton(page).click()
    await expect(page.getByRole('alert')).toHaveText('Only 5 of Desk lamp left.')
    await expect(orderBox(page)).toBeHidden()
  })

  test('places one order on a double click', async ({ page }) => {
    const sent = []
    page.on('request', (r) => { if (r.method() === 'POST') sent.push(r.url()) })
    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).dblclick()
    await expect(orderBox(page)).toBeVisible()
    expect(sent).toHaveLength(1)
  })

  test('cancels an order', async ({ page }) => {
    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).click()
    await cancelButton(page).click()
    await expect(heading(page, 'Order 1048 cancelled')).toBeVisible()
    await expect(cancelButton(page)).toBeHidden()
    expect(await stock(page.request, LAMP)).toBe(5)
  })

  test('explains when the order was packed before the customer cancelled', async ({ page }) => {
    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).click()
    await expect(heading(page, 'Order 1048 received')).toBeVisible()
    expect((await page.request.post('/api/orders/1048/pack')).status()).toBe(200)
    await cancelButton(page).click()
    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.')
    expect(await orders(page.request)).toMatchObject([{ status: 'packed' }])
  })

  test('still lets the customer cancel after a reload', async ({ page }) => {
    await field(page, 'Desk lamp').fill('1')
    await placeButton(page).click()
    await expect(heading(page, 'Order 1048 received')).toBeVisible()
    await page.reload()
    await expect(heading(page, 'Order 1048 received')).toBeVisible()
    await expect(cancelButton(page)).toBeVisible()
  })
})
```

I couldn't run anything here, so these results come from reading the code. The import `../shop.js` means the file goes one folder below `tests/`, for example `tests/e2e/orders.spec.js`.

**Three tests I expect to fail, each pointing to a problem in the app:**

1. **`places one order on a double click`:** the page never disables "Place order" (it only re-enables it), so a double click should send two orders and take stock twice.
2. **`does not let another customer pack an order`:** `/pack` has no permission check, and order numbers are sequential. Anyone can pack anyone's order, which blocks cancellation, and the response shows them what was ordered.
3. **`still lets the customer cancel after a reload`:** the page doesn't load existing orders, so after a reload the customer has no way to cancel there. The ticket doesn't mention reloads, but I read "cancel until packed" as covering them.

**Questions for the team:**

- **Free shipping:** is the 50.00 limit checked before or after the coupon? The code uses the amount after it, so a 50.00 basket with WELCOME10 pays shipping. The test follows the code.
- **Packing:** who is allowed to do it? The cancellation tests pack as the order's owner, so they will need staff credentials once `/pack` is protected.
- **Date:** the page uses Istanbul time whatever the browser's time zone is, and shows no year. The test assumes Istanbul is intended.
- **Coupon:** can a customer use WELCOME10 on every order? The code allows it, and it is case-sensitive. I didn't test either point.

**Noticed outside the tests:** `server.js` matches page files against the full URL, so a link such as `/?utm_source=mail` returns "Nothing here." instead of the shop.