```js
import { test, expect } from '../shop.js';

const item = (sku, qty = 1) => ({ sku, qty });
const order = (client, items, coupon) => client.post('/api/orders', { data: { items, coupon } });

async function placed(client, items = [item('lamp')], coupon) {
  const res = await order(client, items, coupon);
  expect(res.status()).toBe(201);
  return res.json();
}

async function stockOf(client, sku) {
  const products = await (await client.get('/api/products')).json();
  return products.find((p) => p.sku === sku).stock;
}

async function ordersOf(client) {
  return (await client.get('/api/orders')).json();
}

async function expectRefusal(res, status, error) {
  expect(res.status()).toBe(status);
  expect(await res.json()).toEqual({ error });
}

const quantity = (page, name) => page.getByRole('spinbutton', { name });
const placeButton = (page) => page.getByRole('button', { name: 'Place order' });
const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' });
const summary = (page) => page.getByRole('region', { name: 'Order' });

async function orderOnPage(page, quantities = { 'Desk lamp': 1 }, coupon) {
  await page.goto('/');
  for (const [name, qty] of Object.entries(quantities)) {
    await quantity(page, name).fill(String(qty));
  }
  if (coupon) await page.getByLabel('Coupon').fill(coupon);
  await placeButton(page).click();
}

test.describe('prices', () => {
  const cases = [
    { name: 'one lamp pays shipping', items: [item('lamp')], amounts: [4000, 0, 500, 4500] },
    { name: 'just under 50.00 pays shipping', items: [item('shade', 2), item('bulb', 2)], amounts: [4998, 0, 500, 5498] },
    { name: 'exactly 50.00 ships free', items: [item('lamp'), item('bulb', 2)], amounts: [5000, 0, 0, 5000] },
    { name: 'coupon takes 10% off, rounded to the cent', items: [item('shade')], coupon: 'WELCOME10', amounts: [1999, 200, 500, 2299] },
    { name: 'coupon order well over 50.00 ships free', items: [item('lamp'), item('shade')], coupon: 'WELCOME10', amounts: [5999, 600, 0, 5399] },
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

  test('records the order and takes it from stock', async ({ request }) => {
    const items = [item('lamp', 2), item('bulb', 10)];
    const made = await placed(request, items);

    expect(made).toMatchObject({ id: expect.any(Number), status: 'received', items });
    expect(made).not.toHaveProperty('customer');
    expect(await ordersOf(request)).toEqual([made]);
    expect(await stockOf(request, 'lamp')).toBe(3);
    expect(await stockOf(request, 'bulb')).toBe(40);
  });

  test('gives each order its own number', async ({ request }) => {
    const [a, b] = await Promise.all([placed(request), placed(request)]);
    expect(a.id).not.toBe(b.id);
  });

  const badItems = 'Each item must be a product we sell, listed once.';
  const badQty = 'Quantities go from 1 to 10.';
  const invalid = [
    ['no items field', {}, 'Choose at least one product.'],
    ['an empty list', { items: [] }, 'Choose at least one product.'],
    ['an unknown product', { items: [item('sofa')] }, badItems],
    ['a null item', { items: [null] }, badItems],
    ['a product listed twice', { items: [item('bulb'), item('bulb')] }, badItems],
    ['quantity 0', { items: [item('bulb', 0)] }, badQty],
    ['a negative quantity', { items: [item('bulb', -1)] }, badQty],
    ['quantity 11', { items: [item('bulb', 11)] }, badQty],
    ['a fraction', { items: [item('bulb', 1.5)] }, badQty],
    ['a quantity sent as text', { items: [item('bulb', '2')] }, badQty],
    ['an unknown coupon', { items: [item('bulb')], coupon: 'FREE' }, 'We don’t know this coupon.'],
  ];

  for (const [name, data, error] of invalid) {
    test(`refuses ${name}`, async ({ request }) => {
      await expectRefusal(await request.post('/api/orders', { data }), 400, error);
      expect(await ordersOf(request)).toEqual([]);
      expect(await stockOf(request, 'bulb')).toBe(50);
    });
  }

  test('refuses a body that is not JSON', async ({ request }) => {
    const res = await request.post('/api/orders', { data: Buffer.from('{oops') });
    await expectRefusal(res, 400, 'The order could not be read.');
  });

  test('takes nothing from stock when one item is short', async ({ request }) => {
    const res = await order(request, [item('bulb', 3), item('lamp', 6)]);

    await expectRefusal(res, 409, 'Only 5 of Desk lamp left.');
    expect(await stockOf(request, 'bulb')).toBe(50);
    expect(await stockOf(request, 'lamp')).toBe(5);
  });

  test('does not sell the same lamps to two customers at once', async ({ page, request }) => {
    const responses = await Promise.all([
      order(request, [item('lamp', 5)]),
      order(page.request, [item('lamp', 5)]),
    ]);

    expect(responses.map((r) => r.status()).sort()).toEqual([201, 409]);
    expect(await stockOf(request, 'lamp')).toBe(0);
  });
});

test.describe('cancelling and packing through the API', () => {
  test('cancelling a received order returns the stock, only once', async ({ request }) => {
    const { id } = await placed(request, [item('lamp', 2)]);

    const res = await request.post(`/api/orders/${id}/cancel`);
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ id, status: 'cancelled' });
    expect(await stockOf(request, 'lamp')).toBe(5);

    const again = await request.post(`/api/orders/${id}/cancel`);
    await expectRefusal(again, 409, 'This order can no longer be cancelled.');
    expect(await stockOf(request, 'lamp')).toBe(5);
  });

  test('a packed order cannot be cancelled', async ({ request }) => {
    const { id } = await placed(request, [item('lamp', 2)]);
    expect((await request.post(`/api/orders/${id}/pack`)).status()).toBe(200);

    const res = await request.post(`/api/orders/${id}/cancel`);
    await expectRefusal(res, 409, 'This order can no longer be cancelled.');
    expect(await stockOf(request, 'lamp')).toBe(3);
  });

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await placed(request);
    await request.post(`/api/orders/${id}/cancel`);

    await expectRefusal(await request.post(`/api/orders/${id}/pack`), 409, 'This order was cancelled.');
  });

  test('an order that does not exist is not found', async ({ request }) => {
    await expectRefusal(await request.get('/api/orders/9999'), 404, 'There is no such order.');
    await expectRefusal(await request.post('/api/orders/9999/cancel'), 404, 'There is no such order.');
    await expectRefusal(await request.post('/api/orders/9999/pack'), 404, 'There is no such order.');
  });
});

test.describe('privacy between customers', () => {
  test('a customer can read their own order', async ({ request }) => {
    const made = await placed(request);
    const res = await request.get(`/api/orders/${made.id}`);
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual(made);
  });

  test('another customer does not see it in their list', async ({ page, request }) => {
    await placed(request);
    expect(await ordersOf(page.request)).toEqual([]);
  });

  test('another customer cannot read it by its number', async ({ page, request }) => {
    const { id } = await placed(request);
    await expectRefusal(await page.request.get(`/api/orders/${id}`), 404, 'There is no such order.');
  });

  test('another customer cannot cancel it', async ({ page, request }) => {
    const { id } = await placed(request);

    await expectRefusal(await page.request.post(`/api/orders/${id}/cancel`), 404, 'There is no such order.');
    expect((await ordersOf(request))[0].status).toBe('received');
  });
});

test.describe('the page', () => {
  test('shows the order number and total after ordering', async ({ page }) => {
    await page.goto('/');
    await expect(summary(page)).toBeHidden();

    await orderOnPage(page);

    const [made] = await ordersOf(page.request);
    await expect(summary(page).getByRole('heading')).toHaveText(`Order ${made.id} received`);
    await expect(summary(page)).toContainText('Total 45.00');
    await expect(cancelButton(page)).toBeVisible();
  });

  test('orders all three products with the coupon', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1, 'Glass shade': 1, 'Warm bulb': 2 }, '  WELCOME10  ');

    await expect(summary(page)).toContainText('Total 62.99');
    const [made] = await ordersOf(page.request);
    expect(made.items).toEqual([item('lamp'), item('shade'), item('bulb', 2)]);
  });

  test.describe('date', () => {
    // Late evening UTC is already the next day in Istanbul, the zone the page is written to use.
    test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' });

    test('shows the date in the shop’s time zone', async ({ page }) => {
      await orderOnPage(page);
      await expect(summary(page).locator('time')).toHaveText('Placed on 6 March');
    });
  });

  test('asks for a product when none is chosen', async ({ page }) => {
    await page.goto('/');
    await expect(quantity(page, 'Desk lamp')).toBeVisible();
    await placeButton(page).click();

    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.');
    await expect(summary(page)).toBeHidden();
  });

  test('shows a refusal, then clears it once corrected', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 1 }, 'NOPE');
    await expect(page.getByRole('alert')).toHaveText('We don’t know this coupon.');
    await expect(summary(page)).toBeHidden();

    await page.getByLabel('Coupon').fill('WELCOME10');
    await placeButton(page).click();

    await expect(summary(page)).toContainText('Total 41.00');
    await expect(page.getByRole('alert')).toBeEmpty();
  });

  test('says how many are left when stock is short', async ({ page }) => {
    await orderOnPage(page, { 'Desk lamp': 6 });
    await expect(page.getByRole('alert')).toHaveText('Only 5 of Desk lamp left.');
  });

  test('cannot send a second order while the first is on its way', async ({ page }) => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route('**/api/orders', async (route) => {
      await held;
      await route.continue();
    });

    await orderOnPage(page);
    await expect(placeButton(page)).toBeDisabled();
    await page.getByLabel('Coupon').press('Enter');
    release();

    await expect(placeButton(page)).toBeEnabled();
    expect(await ordersOf(page.request)).toHaveLength(1);
  });

  test('cancels an order', async ({ page }) => {
    await orderOnPage(page);
    await cancelButton(page).click();

    await expect(summary(page).getByRole('heading')).toHaveText(/cancelled$/);
    await expect(cancelButton(page)).toBeHidden();
    expect(await stockOf(page.request, 'lamp')).toBe(5);
  });

  test('refuses to cancel an order packed in the meantime', async ({ page, request }) => {
    await orderOnPage(page);
    await expect(cancelButton(page)).toBeVisible();
    const [made] = await ordersOf(page.request);
    expect((await request.post(`/api/orders/${made.id}/pack`)).status()).toBe(200);

    await cancelButton(page).click();

    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.');
    expect((await ordersOf(page.request))[0].status).toBe('packed');
  });

  test('can still cancel after reloading the page', async ({ page }) => {
    await orderOnPage(page);
    await expect(cancelButton(page)).toBeVisible();

    await page.reload();

    await expect(cancelButton(page)).toBeVisible();
  });
});
```

I couldn't run anything here, so these results come from reading the code.

**Two tests should fail, because of problems in the app:**

1. **`another customer cannot read it by its number`:** `GET /api/orders/:id` only checks ownership for `cancel`. Order numbers are sequential, so anyone can read other people's orders by counting. I'd fix this first.
2. **`can still cancel after reloading the page`:** the page never loads existing orders, so after a reload the customer can't cancel from the page, even though the order isn't packed. I read "cancel until the order is packed" as covering this. If it doesn't, drop the test.

**Questions for the team:**

- **Who may pack?** `POST /api/orders/:id/pack` has no authorization, so any customer can pack any order and block its cancellation. The tests use it to stand in for staff. Once there is a staff login, update them and add a test that customers get refused.
- **Is free shipping decided before or after the coupon?** The code uses the discounted amount. A 50.00 basket with `WELCOME10` comes to 45.00 and pays 5.00 shipping. The ticket doesn't say, so no test covers the case where the two rules differ.
- **Which date should customers see?** The date test assumes Istanbul time is intended, whatever the customer's own time zone.

**Smaller things I noticed but didn't test:**

- `welcome10` in lower case is refused.
- A `0` typed into a product field rejects the whole order instead of skipping that product.
- The page doesn't update an order's status when it gets packed. The Cancel button stays until the page is reloaded, and clicking it shows an error.
- A link with a query string, such as `/?utm_source=x`, returns "Nothing here" instead of the shop.