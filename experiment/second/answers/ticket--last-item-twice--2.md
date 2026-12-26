Save this in a subfolder of `tests/`, such as `tests/e2e/shop.spec.js`, so that `../shop.js` resolves to your helper. I haven't run it; the expected results come from reading the code.

```js
import { test, expect } from '../shop.js'

const lamp = (qty = 1) => ({ sku: 'lamp', qty })
const shade = (qty = 1) => ({ sku: 'shade', qty })
const bulb = (qty = 1) => ({ sku: 'bulb', qty })

const post = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } })
const place = async (api, items, coupon) => {
  const res = await post(api, items, coupon)
  expect(res.status()).toBe(201)
  return res.json()
}
const stock = async (api) =>
  Object.fromEntries((await (await api.get('/api/products')).json()).map((p) => [p.sku, p.stock]))
const orders = async (api) => (await api.get('/api/orders')).json()
const FULL = { lamp: 5, shade: 8, bulb: 50 }

test.describe('API: prices', () => {
  const cases = [
    { name: 'one cent under free shipping', items: [shade(), bulb(6)], subtotal: 4999, discount: 0, shipping: 500, total: 5499 },
    { name: 'exactly 50.00 ships free', items: [lamp(), bulb(2)], subtotal: 5000, discount: 0, shipping: 0, total: 5000 },
    { name: 'coupon discount is rounded to the cent', items: [shade()], coupon: 'WELCOME10', subtotal: 1999, discount: 200, shipping: 500, total: 2299 },
    { name: 'free shipping is judged after the discount', items: [lamp(), bulb(2)], coupon: 'WELCOME10', subtotal: 5000, discount: 500, shipping: 500, total: 5000 },
    { name: 'coupon and free shipping together', items: [lamp(), shade()], coupon: 'WELCOME10', subtotal: 5999, discount: 600, shipping: 0, total: 5399 },
  ]
  for (const { name, items, coupon, ...amounts } of cases) {
    test(name, async ({ request }) => {
      expect(await place(request, items, coupon)).toMatchObject({ ...amounts, status: 'received', items })
    })
  }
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

  test('takes stock and lists the order without the customer id', async ({ request }) => {
    const order = await place(request, [lamp(2), bulb(10)])
    expect(order).not.toHaveProperty('customer')
    expect(await orders(request)).toEqual([order])
    expect(await stock(request)).toEqual({ lamp: 3, shade: 8, bulb: 40 })
  })

  const invalid = [
    ['no items', { items: [] }],
    ['items missing', {}],
    ['unknown product', { items: [{ sku: 'sofa', qty: 1 }] }],
    ['product listed twice', { items: [lamp(), lamp()] }],
    ['quantity 0', { items: [lamp(0)] }],
    ['quantity 11', { items: [bulb(11)] }],
    ['fractional quantity', { items: [lamp(1.5)] }],
    ['quantity as text', { items: [lamp('1')] }],
    ['unknown coupon', { items: [lamp()], coupon: 'WELCOME20' }],
  ]
  for (const [name, data] of invalid) {
    test(`refuses ${name}`, async ({ request }) => {
      const res = await request.post('/api/orders', { data })
      expect(res.status()).toBe(400)
      expect(await res.json()).toEqual({ error: expect.any(String) })
      expect(await orders(request)).toEqual([])
      expect(await stock(request)).toEqual(FULL)
    })
  }

  test('refuses a body that is not JSON', async ({ request }) => {
    const res = await request.post('/api/orders', { data: Buffer.from('not json') })
    expect(res.status()).toBe(400)
  })

  test('refuses the whole order when one product runs short', async ({ request }) => {
    const res = await post(request, [bulb(), lamp(6)])
    expect(res.status()).toBe(409)
    expect(await res.json()).toEqual({ error: 'Only 5 of Desk lamp left.' })
    expect(await stock(request)).toEqual(FULL)
  })

  test('does not sell the same lamps to two customers at once', async ({ request, page }) => {
    const responses = await Promise.all([post(request, [lamp(5)]), post(page.request, [lamp(5)])])
    expect(responses.map((r) => r.status()).sort()).toEqual([201, 409])
    expect((await stock(request)).lamp).toBe(0)
  })
})

test.describe('API: cancelling and privacy', () => {
  test('cancelling returns the stock, once only', async ({ request }) => {
    const { id } = await place(request, [lamp(2)])
    const first = await request.post(`/api/orders/${id}/cancel`)
    expect(first.status()).toBe(200)
    expect(await first.json()).toMatchObject({ id, status: 'cancelled' })
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(409)
    expect(await stock(request)).toEqual(FULL)
  })

  test('a packed order cannot be cancelled', async ({ request }) => {
    const { id } = await place(request, [lamp()])
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200)
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(409)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'packed' })
    expect((await stock(request)).lamp).toBe(4)
  })

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await place(request, [lamp()])
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200)
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(409)
  })

  test('another customer cannot see or cancel an order', async ({ request, page }) => {
    const { id } = await place(request, [lamp()])
    const other = page.request
    expect((await other.get(`/api/orders/${id}`)).status()).toBe(404)
    expect((await other.post(`/api/orders/${id}/cancel`)).status()).toBe(404)
    expect(await orders(other)).toEqual([])
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'received' })
  })

  test('another customer cannot pack an order', async ({ request, page }) => {
    const { id } = await place(request, [lamp()])
    const res = await page.request.post(`/api/orders/${id}/pack`)
    expect.soft(res.ok()).toBe(false)
    expect(await (await request.get(`/api/orders/${id}`)).json()).toMatchObject({ status: 'received' })
  })
})

test.describe('page', () => {
  test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' })

  const submit = (page) => page.getByRole('button', { name: 'Place order' }).click()
  const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' })
  const box = (page) => page.getByRole('region', { name: 'Order' })

  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('shows the order number, total and date in Istanbul time', async ({ page }) => {
    await expect(box(page)).toBeHidden()
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByLabel('Glass shade').fill('1')
    await page.getByLabel('Coupon').fill(' WELCOME10 ')
    await submit(page)

    await expect(box(page).getByRole('heading')).toHaveText(/^Order \d+ received$/)
    const [order] = await orders(page.request)
    await expect(box(page).getByRole('heading')).toHaveText(`Order ${order.id} received`)
    await expect(box(page).getByText('Total 53.99', { exact: true })).toBeVisible()
    await expect(box(page).locator('time')).toHaveText('Placed on 6 March')
    expect(order.items).toEqual([lamp(), shade()])
  })

  test('cancels an order', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('2')
    await submit(page)
    await cancelButton(page).click()

    await expect(box(page).getByRole('heading')).toHaveText(/cancelled$/)
    await expect(cancelButton(page)).toBeHidden()
    expect(await stock(page.request)).toEqual(FULL)
  })

  test('explains why a packed order cannot be cancelled', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await submit(page)
    await expect(cancelButton(page)).toBeVisible()
    const [{ id }] = await orders(page.request)
    expect((await page.request.post(`/api/orders/${id}/pack`)).status()).toBe(200)
    await cancelButton(page).click()

    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.')
    expect(await orders(page.request)).toMatchObject([{ id, status: 'packed' }])
  })

  test('shows an error, then clears it when the next try works', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1')
    await page.getByLabel('Coupon').fill('NOPE')
    await submit(page)
    await expect(page.getByRole('alert')).toHaveText('We don’t know this coupon.')
    await expect(box(page)).toBeHidden()

    await page.getByLabel('Coupon').fill('')
    await submit(page)
    await expect(box(page)).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

  test('asks for a product when the form is empty', async ({ page }) => {
    await submit(page)
    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.')
  })

  test('disables the button while an order is being sent', async ({ page }) => {
    let release
    const held = new Promise((done) => { release = done })
    await page.route('**/api/orders', async (route) => {
      await held
      await route.continue()
    })
    await page.getByLabel('Warm bulb').fill('1')
    await submit(page)

    const button = page.getByRole('button', { name: 'Place order' })
    await expect(button).toBeDisabled()
    release()
    await expect(button).toBeEnabled()
    await expect(box(page)).toBeVisible()
  })
})
```

**Two tests should fail, because of problems in the app:**

1. **Overselling** (`does not sell the same lamps to two customers at once`): `place()` checks stock, waits on `record()`, and only then subtracts it. Two orders arriving together can both pass the check, leaving stock at -5. The check and the subtraction need to happen as one step.
2. **Anyone can pack any order** (`another customer cannot pack an order`): `/pack` checks neither ownership nor staff identity, and order numbers are sequential. A stranger could stop customers from cancelling. If packing is meant for staff only, it needs authentication. The two tests that pack as the order's owner would then need a staff login.

**Please confirm these, as the ticket doesn't settle them:**

- **Free shipping with a coupon:** the tests follow the code, which applies the 50.00 limit *after* the discount. A 50.00 basket with WELCOME10 therefore costs 50.00, including shipping.
- **Date:** the tests expect Istanbul time whatever the browser's time zone. The page shows day and month but no year.

**A gap the tests don't cover:** after a reload, the page no longer shows the order or its Cancel button, although the API still allows cancellation. If "cancel until the order is packed" should also hold after a reload, the page needs to load existing orders.