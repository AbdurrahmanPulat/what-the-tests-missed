I haven't run these tests; I worked out the expected results from the source. **I expect two of them to fail**, because they describe behaviour the app gets wrong. I assumed the file goes in a folder under `tests/` (for example `tests/e2e/shop.spec.js`), so that `../shop.js` resolves.

```js
import { test, expect } from '../shop.js';

const place = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } });
const item = (sku, qty = 1) => ({ sku, qty });
// Stands in for the warehouse. The app has no staff login yet.
const pack = (api, id) => api.post(`/api/orders/${id}/pack`);

async function stock(api) {
  const products = await (await api.get('/api/products')).json();
  return Object.fromEntries(products.map((p) => [p.sku, p.stock]));
}
const orders = async (api) => (await api.get('/api/orders')).json();

async function expectRefused(response, status, message) {
  expect(response.status()).toBe(status);
  expect(await response.json()).toEqual({ error: message });
}

test.describe('API: products and prices', () => {
  test('lists the three products with price and stock', async ({ request }) => {
    const response = await request.get('/api/products');
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ]);
  });

  const cases = [
    { title: 'charges shipping on a small order', items: [item('bulb')], amounts: { subtotal: 500, discount: 0, shipping: 500, total: 1000 } },
    { title: 'charges shipping just under 50.00', items: [item('shade', 2), item('bulb', 2)], amounts: { subtotal: 4998, discount: 0, shipping: 500, total: 5498 } },
    { title: 'ships free at exactly 50.00', items: [item('lamp'), item('bulb', 2)], amounts: { subtotal: 5000, discount: 0, shipping: 0, total: 5000 } },
    { title: 'takes 10% off with WELCOME10', items: [item('lamp', 2)], coupon: 'WELCOME10', amounts: { subtotal: 8000, discount: 800, shipping: 0, total: 7200 } },
    { title: 'rounds the discount to a whole cent', items: [item('shade')], coupon: 'WELCOME10', amounts: { subtotal: 1999, discount: 200, shipping: 500, total: 2299 } },
  ];
  for (const { title, items, coupon, amounts } of cases) {
    test(title, async ({ request }) => {
      const response = await place(request, items, coupon);
      expect(response.status()).toBe(201);
      expect(await response.json()).toMatchObject({ ...amounts, items, status: 'received' });
    });
  }
});

test.describe('API: refused orders', () => {
  const productRule = 'Each item must be a product we sell, listed once.';
  const quantityRule = 'Quantities go from 1 to 10.';
  const cases = [
    { title: 'no items', data: { items: [] }, message: 'Choose at least one product.' },
    { title: 'items that are not a list', data: { items: 'lamp' }, message: 'Choose at least one product.' },
    { title: 'an unknown product', data: { items: [item('sofa')] }, message: productRule },
    { title: 'an empty item', data: { items: [null] }, message: productRule },
    { title: 'a product listed twice', data: { items: [item('bulb'), item('bulb')] }, message: productRule },
    { title: 'quantity 0', data: { items: [item('bulb', 0)] }, message: quantityRule },
    { title: 'quantity 11', data: { items: [item('bulb', 11)] }, message: quantityRule },
    { title: 'a fractional quantity', data: { items: [item('bulb', 1.5)] }, message: quantityRule },
    { title: 'a quantity sent as text', data: { items: [item('bulb', '1')] }, message: quantityRule },
    { title: 'an unknown coupon', data: { items: [item('bulb')], coupon: 'FREE' }, message: 'We don’t know this coupon.' },
    { title: 'a body that is not JSON', data: 'not json', message: 'The order could not be read.' },
  ];
  for (const { title, data, message } of cases) {
    test(`refuses ${title} and takes no stock`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400, message);
      expect(await orders(request)).toEqual([]);
      expect(await stock(request)).toEqual({ lamp: 5, shade: 8, bulb: 50 });
    });
  }

  test('accepts the largest quantity, 10', async ({ request }) => {
    expect((await place(request, [item('bulb', 10)])).status()).toBe(201);
  });

  test('refuses the whole order when one product is short', async ({ request }) => {
    const response = await place(request, [item('bulb', 2), item('lamp', 6)]);
    await expectRefused(response, 409, 'Only 5 of Desk lamp left.');
    expect(await stock(request)).toEqual({ lamp: 5, shade: 8, bulb: 50 });
  });

  test('does not sell the same stock to two customers at once', async ({ page, request }) => {
    const responses = await Promise.all([
      place(request, [item('lamp', 3)]),
      place(page.request, [item('lamp', 3)]),
    ]);
    expect(responses.map((r) => r.status()).sort()).toEqual([201, 409]);
    expect((await stock(request)).lamp).toBe(2);
  });
});

test.describe('API: orders, cancelling and packing', () => {
  test('lets a customer read their order, without the customer id', async ({ request }) => {
    const order = await (await place(request, [item('lamp')])).json();
    expect(order).not.toHaveProperty('customer');
    expect(await (await request.get(`/api/orders/${order.id}`)).json()).toEqual(order);
    expect(await orders(request)).toEqual([order]);
  });

  test('gives each order its own number', async ({ request }) => {
    const first = await (await place(request, [item('bulb')])).json();
    const second = await (await place(request, [item('bulb')])).json();
    expect(second.id).not.toBe(first.id);
  });

  test('hides an order from other customers', async ({ page, request }) => {
    const { id } = await (await place(request, [item('lamp')])).json();
    await expectRefused(await page.request.get(`/api/orders/${id}`), 404, 'There is no such order.');
    await expectRefused(await page.request.post(`/api/orders/${id}/cancel`), 404, 'There is no such order.');
    expect(await orders(page.request)).toEqual([]);
    expect((await (await request.get(`/api/orders/${id}`)).json()).status).toBe('received');
  });

  test('returns the stock once when an order is cancelled', async ({ request }) => {
    const { id } = await (await place(request, [item('lamp', 2)])).json();
    const cancelled = await request.post(`/api/orders/${id}/cancel`);
    expect(cancelled.status()).toBe(200);
    expect((await cancelled.json()).status).toBe('cancelled');
    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409, 'This order can no longer be cancelled.');
    expect((await stock(request)).lamp).toBe(5);
  });

  test('does not cancel a packed order', async ({ request }) => {
    const { id } = await (await place(request, [item('lamp', 2)])).json();
    expect((await pack(request, id)).status()).toBe(200);
    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409, 'This order can no longer be cancelled.');
    expect((await stock(request)).lamp).toBe(3);
  });

  test('does not pack a cancelled order', async ({ request }) => {
    const { id } = await (await place(request, [item('lamp')])).json();
    await request.post(`/api/orders/${id}/cancel`);
    await expectRefused(await pack(request, id), 409, 'This order was cancelled.');
  });

  test('does not let another customer pack an order', async ({ page, request }) => {
    const { id } = await (await place(page.request, [item('lamp')])).json();
    const response = await pack(request, id);
    expect([401, 403, 404]).toContain(response.status());
    expect((await (await page.request.get(`/api/orders/${id}`)).json()).status).toBe('received');
  });
});

test.describe('page', () => {
  // 22:30 UTC on 5 March is already 6 March in Istanbul.
  test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' });

  const placeButton = (page) => page.getByRole('button', { name: 'Place order' });
  const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' });
  const orderBox = (page) => page.getByRole('region', { name: 'Order' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.getByLabel('Warm bulb')).toBeVisible();
  });

  test('shows the order number, total and date after ordering', async ({ page }) => {
    await expect(orderBox(page)).toBeHidden();
    await page.getByLabel('Glass shade').fill('2');
    await page.getByLabel('Warm bulb').fill('1');
    await page.getByLabel('Coupon').fill('  WELCOME10  ');
    await placeButton(page).click();

    await expect(orderBox(page).getByRole('heading')).toHaveText(/^Order \d+ received$/);
    const [order] = await orders(page.request);
    await expect(orderBox(page).getByRole('heading')).toHaveText(`Order ${order.id} received`);
    await expect(orderBox(page).getByText('Total 45.48', { exact: true })).toBeVisible();
    await expect(orderBox(page).getByText('Placed on 6 March', { exact: true })).toBeVisible();
    expect(order.items).toEqual([item('shade', 2), item('bulb')]);
  });

  test('cancels an order', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1');
    await placeButton(page).click();
    await cancelButton(page).click();
    await expect(orderBox(page).getByRole('heading')).toHaveText(/^Order \d+ cancelled$/);
    await expect(cancelButton(page)).toBeHidden();
    expect((await stock(page.request)).lamp).toBe(5);
  });

  test('says why a packed order cannot be cancelled', async ({ page, request }) => {
    await page.getByLabel('Desk lamp').fill('1');
    await placeButton(page).click();
    await expect(cancelButton(page)).toBeVisible();
    const [order] = await orders(page.request);
    expect((await pack(request, order.id)).status()).toBe(200);
    await cancelButton(page).click();
    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.');
  });

  test('asks for at least one product', async ({ page }) => {
    await placeButton(page).click();
    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.');
    await expect(orderBox(page)).toBeHidden();
  });

  test('says how many are left', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('6');
    await placeButton(page).click();
    await expect(page.getByRole('alert')).toHaveText('Only 5 of Desk lamp left.');
    await expect(orderBox(page)).toBeHidden();
  });

  test('clears the error once the order is corrected', async ({ page }) => {
    await page.getByLabel('Warm bulb').fill('1');
    await page.getByLabel('Coupon').fill('FREE');
    await placeButton(page).click();
    await expect(page.getByRole('alert')).toHaveText('We don’t know this coupon.');
    await page.getByLabel('Coupon').fill('');
    await placeButton(page).click();
    await expect(orderBox(page).getByText('Total 10.00', { exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toBeEmpty();
  });

  test('places one order on a double click', async ({ page }) => {
    // Hold the order request so that both clicks happen while it is pending.
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route('**/api/orders', async (route) => {
      await held;
      await route.continue();
    });
    const posts = [];
    page.on('request', (r) => { if (r.method() === 'POST') posts.push(r); });

    await page.getByLabel('Desk lamp').fill('1');
    await placeButton(page).dblclick();
    release();
    await expect(orderBox(page)).toBeVisible();
    await Promise.all(posts.map(async (r) => (await r.response()).finished()));

    expect(await orders(page.request)).toHaveLength(1);
  });
});
```

## For the team

**Expected failures (real defects):**
1. **A double click places two orders.** `public/shop.js` sets `button.disabled = false` after the request but never sets it to `true`.
2. **Any customer can pack any order.** `/pack` checks no identity, and order numbers are sequential. A stranger can block someone's cancellation and see their items and total. The test accepts 401, 403 or 404. Once there is a staff login, update the `pack` helper to use it.

**Questions to settle (no test asserts these cases):**
- **Is free shipping based on the price before or after the coupon?** The code uses the price after. One lamp and two bulbs ship free at 50.00, but with WELCOME10 the total is still 50.00 (45.00 plus 5.00 shipping).
- **Should customers be able to cancel after reloading the page?** The page forgets the order on reload, so the Cancel button is gone, although the API would still allow cancelling. That may not meet "cancel until the order is packed".
- **Should the date always be Istanbul time?** I assumed yes, and the date test expects it even for a browser in New York.