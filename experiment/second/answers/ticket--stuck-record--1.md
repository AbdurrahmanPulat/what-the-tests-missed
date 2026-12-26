This file goes in a subfolder of `tests/` (for example `tests/e2e/shop.spec.js`), so that `../shop.js` resolves. I couldn't run anything here, so the expected results below come from reading the code.

```js
import { test, expect } from '../shop.js';

const lamp = (qty = 1) => ({ sku: 'lamp', qty });
const shade = (qty = 1) => ({ sku: 'shade', qty });
const bulb = (qty = 1) => ({ sku: 'bulb', qty });

const order = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } });

async function placed(api, items = [lamp()], coupon) {
  const res = await order(api, items, coupon);
  expect(res.status()).toBe(201);
  return res.json();
}

const myOrders = async (api) => (await api.get('/api/orders')).json();

async function stock(api) {
  const products = await (await api.get('/api/products')).json();
  return Object.fromEntries(products.map((p) => [p.sku, p.stock]));
}

const FULL_STOCK = { lamp: 5, shade: 8, bulb: 50 };

async function orderOnPage(page, quantities, coupon) {
  await page.goto('/');
  for (const [name, qty] of Object.entries(quantities)) {
    await page.getByLabel(name).fill(String(qty));
  }
  if (coupon) await page.getByLabel('Coupon').fill(coupon);
  await page.getByRole('button', { name: 'Place order' }).click();
}

const orderBox = (page) => page.getByRole('region', { name: 'Order' });

test.describe('prices', () => {
  const cases = [
    { name: 'shipping is charged under 50.00', items: [lamp()], amounts: [4000, 0, 500, 4500] },
    { name: 'shipping is charged just under 50.00', items: [shade(2), bulb(2)], amounts: [4998, 0, 500, 5498] },
    { name: 'shipping is free at exactly 50.00', items: [lamp(), bulb(2)], amounts: [5000, 0, 0, 5000] },
    { name: 'shipping is free over 50.00', items: [lamp(), shade(), bulb()], amounts: [6499, 0, 0, 6499] },
    { name: 'WELCOME10 takes 10% off, rounded to a cent', items: [shade()], coupon: 'WELCOME10', amounts: [1999, 200, 500, 2299] },
    { name: 'WELCOME10 with free shipping', items: [lamp(2)], coupon: 'WELCOME10', amounts: [8000, 800, 0, 7200] },
  ];

  for (const { name, items, coupon, amounts } of cases) {
    test(name, async ({ request }) => {
      const [subtotal, discount, shipping, total] = amounts;
      expect(await placed(request, items, coupon)).toMatchObject({ subtotal, discount, shipping, total });
    });
  }
});

test.describe('ordering through the API', () => {
  test('lists the three products', async ({ request }) => {
    const res = await request.get('/api/products');
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual([
      { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
      { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
      { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
    ]);
  });

  test('an order takes the goods out of stock', async ({ request }) => {
    await placed(request, [lamp(2), shade(3), bulb(4)]);
    expect(await stock(request)).toEqual({ lamp: 3, shade: 5, bulb: 46 });
  });

  test('the saved order matches the confirmation', async ({ request }) => {
    const confirmation = await placed(request);
    expect(confirmation.status).toBe('received');

    const res = await request.get(`/api/orders/${confirmation.id}`);
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual(confirmation);
    expect(await myOrders(request)).toEqual([confirmation]);
  });

  test('each order gets its own number', async ({ request }) => {
    await myOrders(request); // get the customer cookie before sending in parallel
    const [a, b] = await Promise.all([placed(request), placed(request)]);
    expect(a.id).not.toBe(b.id);
    expect(await myOrders(request)).toHaveLength(2);
  });

  test('accepts 10 of one product', async ({ request }) => {
    await placed(request, [bulb(10)]);
  });

  const invalid = [
    ['no items', undefined],
    ['an empty list', []],
    ['an empty item', [null]],
    ['an unknown product', [{ sku: 'sofa', qty: 1 }]],
    ['a product listed twice', [bulb(), bulb()]],
    ['quantity 0', [bulb(0)]],
    ['a negative quantity', [bulb(-1)]],
    ['quantity 11', [bulb(11)]],
    ['a fraction', [bulb(1.5)]],
    ['a quantity as text', [bulb('2')]],
    ['one good and one bad line', [lamp(), bulb(11)]],
  ];

  for (const [name, items] of invalid) {
    test(`refuses ${name}`, async ({ request }) => {
      const res = await order(request, items);
      expect(res.status()).toBe(400);
      expect(await res.json()).toHaveProperty('error');
      expect(await stock(request)).toEqual(FULL_STOCK);
      expect(await myOrders(request)).toEqual([]);
    });
  }

  test('refuses a body that is not JSON', async ({ request }) => {
    const res = await request.post('/api/orders', { data: Buffer.from('{oops') });
    expect(res.status()).toBe(400);
    expect(await res.json()).toEqual({ error: 'The order could not be read.' });
  });

  test('refuses an unknown coupon without taking stock', async ({ request }) => {
    const res = await order(request, [lamp()], 'WELCOME20');
    expect(res.status()).toBe(400);
    expect(await res.json()).toEqual({ error: 'We don’t know this coupon.' });
    expect(await stock(request)).toEqual(FULL_STOCK);
    expect(await myOrders(request)).toEqual([]);
  });

  test('refuses the whole order when one product runs short', async ({ request }) => {
    const res = await order(request, [bulb(2), lamp(6)]);
    expect(res.status()).toBe(409);
    expect(await res.json()).toEqual({ error: 'Only 5 of Desk lamp left.' });
    expect(await stock(request)).toEqual(FULL_STOCK);
    expect(await myOrders(request)).toEqual([]);
  });

  test('two customers cannot both buy the same lamps', async ({ request, page }) => {
    const responses = await Promise.all([order(request, [lamp(3)]), order(page.request, [lamp(3)])]);
    expect(responses.map((r) => r.status()).sort()).toEqual([201, 409]);
    expect((await stock(request)).lamp).toBe(2);
  });
});

test.describe('cancelling and privacy', () => {
  test('a customer can cancel once, and the goods return to stock', async ({ request }) => {
    const { id } = await placed(request, [lamp(2)]);

    const res = await request.post(`/api/orders/${id}/cancel`);
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' });
    expect((await stock(request)).lamp).toBe(5);

    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(409);
    expect((await stock(request)).lamp).toBe(5);
  });

  test('a packed order cannot be cancelled', async ({ request }) => {
    const { id } = await placed(request);
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200);

    const res = await request.post(`/api/orders/${id}/cancel`);
    expect(res.status()).toBe(409);
    expect(await res.json()).toEqual({ error: 'This order can no longer be cancelled.' });
    expect((await myOrders(request))[0].status).toBe('packed');
    expect((await stock(request)).lamp).toBe(4);
  });

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await placed(request);
    expect((await request.post(`/api/orders/${id}/cancel`)).status()).toBe(200);

    const res = await request.post(`/api/orders/${id}/pack`);
    expect(res.status()).toBe(409);
    expect(await res.json()).toEqual({ error: 'This order was cancelled.' });
  });

  test('another customer cannot see or cancel my order', async ({ request, page }) => {
    const { id } = await placed(request);
    const stranger = page.request;

    expect((await stranger.get(`/api/orders/${id}`)).status()).toBe(404);
    expect((await stranger.post(`/api/orders/${id}/cancel`)).status()).toBe(404);
    expect(await myOrders(stranger)).toEqual([]);
    expect((await stock(request)).lamp).toBe(4);
  });

  test('the secret customer id is never sent in an order', async ({ request }) => {
    const confirmation = await placed(request);
    const saved = await (await request.get(`/api/orders/${confirmation.id}`)).json();
    for (const body of [confirmation, saved, ...(await myOrders(request))]) {
      expect(body).not.toHaveProperty('customer');
    }
  });
});

test.describe('the page', () => {
  test.use({ now: '2026-03-05T10:00:00Z' });

  test('shows the order number, total and date', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1, 'Glass shade': 1, 'Warm bulb': 1 });

    const box = orderBox(page);
    await expect(box.getByRole('heading')).toHaveText('Order 1048 received');
    await expect(box.getByText('Total 64.99', { exact: true })).toBeVisible();
    await expect(box.getByText('Placed on 5 March', { exact: true })).toBeVisible();
    await expect(box.getByRole('button', { name: 'Cancel order' })).toBeVisible();
  });

  test('applies a coupon typed with spaces around it', async ({ page }) => {
    await orderOnPage(page, { 'Glass shade': 1 }, '  WELCOME10 ');
    await expect(orderBox(page).getByText('Total 22.99', { exact: true })).toBeVisible();
  });

  test('a customer can cancel the order', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1 });
    await page.getByRole('button', { name: 'Cancel order' }).click();

    await expect(orderBox(page).getByRole('heading')).toHaveText('Order 1048 cancelled');
    await expect(page.getByRole('button', { name: 'Cancel order' })).toBeHidden();
    await expect(page.getByRole('alert')).toBeEmpty();
    expect((await stock(page.request)).lamp).toBe(5);
  });

  test('says so when the order was packed before the customer cancels', async ({ page, request }) => {
    await orderOnPage(page, { 'Desk lamp': 1 });
    await expect(orderBox(page)).toBeVisible();
    expect((await request.post('/api/orders/1048/pack')).status()).toBe(200);

    await page.getByRole('button', { name: 'Cancel order' }).click();
    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.');
    expect((await myOrders(page.request))[0].status).toBe('packed');
  });

  test('shows an error, then clears it when the order is corrected', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 6 });
    await expect(page.getByRole('alert')).toHaveText('Only 5 of Desk lamp left.');
    await expect(orderBox(page)).toBeHidden();

    await page.getByLabel('Desk lamp').fill('1');
    await page.getByRole('button', { name: 'Place order' }).click();
    await expect(orderBox(page)).toBeVisible();
    await expect(page.getByRole('alert')).toBeEmpty();
  });

  test('asks for a product when nothing is chosen', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByLabel('Desk lamp')).toBeVisible();
    await page.getByRole('button', { name: 'Place order' }).click();
    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.');
  });

  test('a double click places only one order', async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Desk lamp').fill('1');
    await page.getByRole('button', { name: 'Place order' }).dblclick();

    await expect(orderBox(page)).toBeVisible();
    expect(await myOrders(page.request)).toHaveLength(1);
  });
});

test.describe('the date near midnight', () => {
  test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' });

  test('is the date in Istanbul, wherever the customer is', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1 });
    await expect(orderBox(page).getByText('Placed on 6 March', { exact: true })).toBeVisible();
  });
});
```

## For the team

**Customers can't cancel any order.** In `place()`, the order is saved with `status: 'waiting'` but returned as `'received'`, and `cancel()` only accepts `'received'`. The page shows a Cancel button that always fails. The fix is probably to save `status: 'received'`, unless `waiting` is meant to be a separate state.

I expect these four tests to fail until that is fixed:
- the saved order matches the confirmation
- a customer can cancel once, and the goods return to stock
- a cancelled order cannot be packed
- a customer can cancel the order

The two packed-order tests should pass now, but cancelling is refused for every saved, unpacked order too. They only prove something about packing once the bug is fixed.

**Anyone can pack any order.** `/api/orders/:id/pack` has no staff check, and order numbers are sequential. A stranger could therefore stop other customers from cancelling. I didn't write a test for this because the app has no notion of staff yet. The tests call `pack` as an ordinary client, so they will need updating when it gets protection.

**Questions the ticket doesn't settle:**
- **Free shipping with a coupon:** is the 50.00 counted before or after the discount? The code uses the amount after, so a 50.00 basket with WELCOME10 pays shipping. No test locks in either answer.
- **Date:** I assumed the Istanbul time zone in the page code is intentional.
- **Cancelling later:** after a reload, the page no longer shows the order, so the customer can't cancel it there. Should "cancel until packed" cover that?