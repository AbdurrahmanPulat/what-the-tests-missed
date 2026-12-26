I couldn't run anything here, so these tests are untested. From reading the code, I expect **three tests to fail** because of problems in the app.

```js
import { test, expect } from '../shop.js';

const item = (sku, qty = 1) => ({ sku, qty });
const order = (api, items, coupon) => api.post('/api/orders', { data: { items, coupon } });

async function placed(api, items = [item('lamp')], coupon) {
  const res = await order(api, items, coupon);
  expect(res.status()).toBe(201);
  return res.json();
}

// The app has no staff sign-in. When it gets one, add it here.
async function packAsStaff(api, id) {
  const res = await api.post(`/api/orders/${id}/pack`);
  expect(res.status()).toBe(200);
}

async function stock(api, sku) {
  const products = await (await api.get('/api/products')).json();
  return products.find((p) => p.sku === sku).stock;
}

async function expectRefused(res, status, message) {
  expect(res.status()).toBe(status);
  expect(await res.json()).toEqual({ error: message });
}

test.describe('API: prices', () => {
  const cases = [
    { name: 'adds shipping below 50.00', items: [item('shade', 2), item('bulb', 2)], subtotal: 4998, discount: 0, shipping: 500, total: 5498 },
    { name: 'ships free at exactly 50.00', items: [item('bulb', 10)], subtotal: 5000, discount: 0, shipping: 0, total: 5000 },
    { name: 'rounds the 10% discount to the cent', items: [item('shade')], coupon: 'WELCOME10', subtotal: 1999, discount: 200, shipping: 500, total: 2299 },
    { name: 'ships free when the discounted sum is over 50.00', items: [item('shade', 3)], coupon: 'WELCOME10', subtotal: 5997, discount: 600, shipping: 0, total: 5397 },
    // Current rule; the ticket does not say which amount counts.
    { name: 'judges free shipping after the discount', items: [item('lamp'), item('bulb', 2)], coupon: 'WELCOME10', subtotal: 5000, discount: 500, shipping: 500, total: 5000 },
  ];

  for (const { name, items, coupon, ...amounts } of cases) {
    test(name, async ({ request }) => {
      expect(await placed(request, items, coupon)).toMatchObject(amounts);
    });
  }
});

test.describe('API: ordering', () => {
  const refusals = [
    { name: 'no items', items: [], message: 'Choose at least one product.' },
    { name: 'unknown product', items: [item('sofa')], message: 'Each item must be a product we sell, listed once.' },
    { name: 'product listed twice', items: [item('bulb'), item('bulb')], message: 'Each item must be a product we sell, listed once.' },
    { name: 'quantity 0', items: [item('bulb', 0)], message: 'Quantities go from 1 to 10.' },
    { name: 'quantity 11', items: [item('bulb', 11)], message: 'Quantities go from 1 to 10.' },
    { name: 'fractional quantity', items: [item('bulb', 1.5)], message: 'Quantities go from 1 to 10.' },
    { name: 'quantity as text', items: [item('bulb', '2')], message: 'Quantities go from 1 to 10.' },
    { name: 'unknown coupon', items: [item('bulb')], coupon: 'WELCOME20', message: 'We don’t know this coupon.' },
  ];

  for (const { name, items, coupon, message } of refusals) {
    test(`refuses ${name}`, async ({ request }) => {
      await expectRefused(await order(request, items, coupon), 400, message);
      expect(await stock(request, 'bulb')).toBe(50);
      expect(await (await request.get('/api/orders')).json()).toEqual([]);
    });
  }

  test('refuses a body that is not JSON', async ({ request }) => {
    const res = await request.post('/api/orders', { data: Buffer.from('{oops') });
    await expectRefused(res, 400, 'The order could not be read.');
  });

  test('takes what was ordered from stock', async ({ request }) => {
    await placed(request, [item('lamp', 2), item('bulb', 3)]);
    expect(await stock(request, 'lamp')).toBe(3);
    expect(await stock(request, 'bulb')).toBe(47);
  });

  test('takes nothing when one item is short', async ({ request }) => {
    const res = await order(request, [item('bulb', 2), item('lamp', 6)]);
    await expectRefused(res, 409, 'Only 5 of Desk lamp left.');
    expect(await stock(request, 'bulb')).toBe(50);
    expect(await stock(request, 'lamp')).toBe(5);
  });

  test('does not oversell to simultaneous orders', async ({ request }) => {
    const responses = await Promise.all([
      order(request, [item('lamp', 3)]),
      order(request, [item('lamp', 3)]),
    ]);
    expect(responses.map((r) => r.status()).sort()).toEqual([201, 409]);
    expect(await stock(request, 'lamp')).toBe(2);
  });
});

test.describe('API: orders and cancelling', () => {
  test('shows customers their own orders, without the customer id', async ({ request }) => {
    const mine = await placed(request);
    expect(mine).not.toHaveProperty('customer');
    expect(await (await request.get('/api/orders')).json()).toEqual([mine]);
    expect(await (await request.get(`/api/orders/${mine.id}`)).json()).toEqual(mine);
  });

  test('hides an order from another customer', async ({ request, page }) => {
    const { id } = await placed(request);
    const stranger = page.request;
    await expectRefused(await stranger.get(`/api/orders/${id}`), 404, 'There is no such order.');
    await expectRefused(await stranger.post(`/api/orders/${id}/cancel`), 404, 'There is no such order.');
    expect(await (await stranger.get('/api/orders')).json()).toEqual([]);
  });

  // Expected to fail: anyone can pack any order.
  test('does not let another customer pack an order', async ({ request, page }) => {
    const { id } = await placed(request);
    const res = await page.request.post(`/api/orders/${id}/pack`);
    expect.soft(res.ok()).toBe(false);
    expect((await (await request.get(`/api/orders/${id}`)).json()).status).toBe('received');
  });

  test('cancels a received order, once', async ({ request }) => {
    const { id } = await placed(request);
    const res = await request.post(`/api/orders/${id}/cancel`);
    expect(res.status()).toBe(200);
    expect((await res.json()).status).toBe('cancelled');
    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409, 'This order can no longer be cancelled.');
  });

  test('refuses to cancel a packed order', async ({ request }) => {
    const { id } = await placed(request);
    await packAsStaff(request, id);
    await expectRefused(await request.post(`/api/orders/${id}/cancel`), 409, 'This order can no longer be cancelled.');
  });

  test('refuses to pack a cancelled order', async ({ request }) => {
    const { id } = await placed(request);
    await request.post(`/api/orders/${id}/cancel`);
    await expectRefused(await request.post(`/api/orders/${id}/pack`), 409, 'This order was cancelled.');
  });

  // Expected to fail: cancelled items never go back on sale.
  test('returns cancelled items to stock', async ({ request }) => {
    const { id } = await placed(request, [item('lamp', 5)]);
    const res = await request.post(`/api/orders/${id}/cancel`);
    expect(res.status()).toBe(200);
    expect(await stock(request, 'lamp')).toBe(5);
  });
});

test.describe('page', () => {
  const summary = (page) => page.getByRole('region', { name: 'Order' });
  const submit = (page) => page.getByRole('button', { name: 'Place order' }).click();

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('orders lamps, shades and bulbs together', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1');
    await page.getByLabel('Glass shade').fill('1');
    await page.getByLabel('Warm bulb').fill('2');
    await submit(page);
    await expect(summary(page).getByRole('heading')).toHaveText('Order 1048 received');
    await expect(summary(page)).toContainText('Total 69.99');
  });

  test('applies the coupon, ignoring spaces around it', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1');
    await page.getByLabel('Coupon').fill('  WELCOME10 ');
    await submit(page);
    await expect(summary(page)).toContainText('Total 41.00');
  });

  test('shows an error, then clears it after a good order', async ({ page }) => {
    await submit(page);
    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.');
    await expect(summary(page)).toBeHidden();

    await page.getByLabel('Desk lamp').fill('1');
    await submit(page);
    await expect(summary(page)).toBeVisible();
    await expect(page.getByRole('alert')).toHaveText('');
  });

  test('says how many are left when stock is short', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('6');
    await submit(page);
    await expect(page.getByRole('alert')).toHaveText('Only 5 of Desk lamp left.');
    await expect(summary(page)).toBeHidden();
  });

  test('cancels an order', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1');
    await submit(page);
    await summary(page).getByRole('button', { name: 'Cancel order' }).click();
    await expect(summary(page).getByRole('heading')).toHaveText('Order 1048 cancelled');
    await expect(summary(page).getByRole('button', { name: 'Cancel order' })).toBeHidden();
  });

  test('explains why a just-packed order cannot be cancelled', async ({ page, request }) => {
    await page.getByLabel('Desk lamp').fill('1');
    await submit(page);
    await expect(summary(page)).toBeVisible();
    await packAsStaff(request, 1048);
    await summary(page).getByRole('button', { name: 'Cancel order' }).click();
    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.');
  });

  // Expected to fail: the order and its Cancel button vanish on reload.
  test('can still cancel after a reload', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1');
    await submit(page);
    await expect(summary(page)).toBeVisible();
    await page.reload();
    await summary(page).getByRole('button', { name: 'Cancel order' }).click();
    await expect(summary(page).getByRole('heading')).toHaveText('Order 1048 cancelled');
  });
});

test.describe('page: order date', () => {
  // 22:30 UTC on 5 March is already 6 March in Istanbul.
  test.use({ now: '2026-03-05T22:30:00Z', timezoneId: 'America/New_York' });

  test('shows the date in Istanbul time, whatever the browser time zone', async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Desk lamp').fill('1');
    await page.getByRole('button', { name: 'Place order' }).click();
    await expect(page.locator('time')).toHaveText('Placed on 6 March');
  });
});
```

## For the team

**Expected failures**
1. **Anyone can pack any order (most serious).** `/pack` checks no identity, and order numbers are sequential. A stranger can stop others from cancelling, and the response shows them the order's contents. It needs staff authentication.
2. **Cancelling doesn't restore stock.** Five cancelled lamps leave the shop sold out. The ticket doesn't mention stock, so confirm this is unintended.
3. **A reload loses the order.** The customer can no longer cancel from the page, although the API still allows it. The page never loads existing orders.

**Decisions to confirm** (the tests assume the current behaviour)
- **Free shipping** is judged after the discount. A 50.00 basket with WELCOME10 pays shipping and totals 50.00.
- **Dates** use Istanbul time and show no year.

**Also noticed, not tested**
- The page shows no product prices, and no shipping or discount breakdown.
- Typing `0` for a product gives a quantity error instead of skipping that product.
- The coupon is case-sensitive, so `welcome10` is rejected.
- After a refused cancel, the page still says "received" and still offers the button.