```js
import { test, expect } from '../shop.js';

const UNKNOWN_COUPON = 'We don’t know this coupon.';

const order = (request, items, coupon) =>
  request.post('/api/orders', { data: { items, coupon } });

async function placed(request, items = [{ sku: 'lamp', qty: 1 }], coupon) {
  const res = await order(request, items, coupon);
  expect(res.status()).toBe(201);
  return res.json();
}

async function stock(request) {
  const products = await (await request.get('/api/products')).json();
  return Object.fromEntries(products.map((p) => [p.sku, p.stock]));
}

const myOrders = async (request) => (await request.get('/api/orders')).json();
const pack = (request, id) => request.post(`/api/orders/${id}/pack`);
const cancel = (request, id) => request.post(`/api/orders/${id}/cancel`);

async function expectRefused(res, status, message) {
  expect(res.status()).toBe(status);
  expect(await res.json()).toEqual({ error: message });
}

test.describe('API: prices', () => {
  const cases = [
    { name: 'one lamp pays shipping', items: { lamp: 1 }, expected: [4000, 0, 500, 4500] },
    { name: '49.99 pays shipping', items: { shade: 1, bulb: 6 }, expected: [4999, 0, 500, 5499] },
    { name: 'exactly 50.00 ships free', items: { lamp: 1, bulb: 2 }, expected: [5000, 0, 0, 5000] },
    { name: 'the coupon takes 10% off', items: { lamp: 1 }, coupon: 'WELCOME10', expected: [4000, 400, 500, 4100] },
    { name: 'the discount is rounded to a cent', items: { shade: 1 }, coupon: 'WELCOME10', expected: [1999, 200, 500, 2299] },
    { name: 'free shipping is judged after the discount', items: { lamp: 1, bulb: 2 }, coupon: 'WELCOME10', expected: [5000, 500, 500, 5000] },
    { name: 'over 50.00 after the discount ships free', items: { lamp: 1, bulb: 4 }, coupon: 'WELCOME10', expected: [6000, 600, 0, 5400] },
  ];

  for (const { name, items, coupon, expected } of cases) {
    test(name, async ({ request }) => {
      const lines = Object.entries(items).map(([sku, qty]) => ({ sku, qty }));
      const [subtotal, discount, shipping, total] = expected;
      expect(await placed(request, lines, coupon)).toMatchObject({ subtotal, discount, shipping, total });
    });
  }
});

test.describe('API: ordering', () => {
  test.use({ now: '2026-03-05T10:00:00Z' });

  test('an order is stored, dated, and takes stock', async ({ request }) => {
    const items = [{ sku: 'lamp', qty: 2 }, { sku: 'shade', qty: 1 }, { sku: 'bulb', qty: 10 }];
    const made = await placed(request, items);

    expect(made).toMatchObject({ status: 'received', placedAt: '2026-03-05T10:00:00.000Z', items });
    expect(made).not.toHaveProperty('customer');
    expect(await myOrders(request)).toEqual([made]);
    expect(await (await request.get(`/api/orders/${made.id}`)).json()).toEqual(made);
    expect(await stock(request)).toEqual({ lamp: 3, shade: 7, bulb: 40 });
  });

  const lines = 'Each item must be a product we sell, listed once.';
  const quantity = 'Quantities go from 1 to 10.';
  const empty = 'Choose at least one product.';
  const lamp = { sku: 'lamp', qty: 1 };
  const invalid = [
    ['no items', { items: [] }, empty],
    ['missing items', {}, empty],
    ['items that are not a list', { items: 'lamp' }, empty],
    ['an unknown product', { items: [{ sku: 'sofa', qty: 1 }] }, lines],
    ['a null item', { items: [null] }, lines],
    ['a product listed twice', { items: [lamp, lamp] }, lines],
    ['quantity 0', { items: [{ sku: 'bulb', qty: 0 }] }, quantity],
    ['a negative quantity', { items: [{ sku: 'bulb', qty: -1 }] }, quantity],
    ['quantity 11', { items: [{ sku: 'bulb', qty: 11 }] }, quantity],
    ['a fraction', { items: [{ sku: 'bulb', qty: 1.5 }] }, quantity],
    ['a quantity as text', { items: [{ sku: 'bulb', qty: '2' }] }, quantity],
    ['a bad second line', { items: [lamp, { sku: 'bulb', qty: 11 }] }, quantity],
    ['an unknown coupon', { items: [lamp], coupon: 'FREE100' }, UNKNOWN_COUPON],
  ];

  for (const [name, data, message] of invalid) {
    test(`refuses ${name} and changes nothing`, async ({ request }) => {
      await expectRefused(await request.post('/api/orders', { data }), 400, message);
      expect(await myOrders(request)).toEqual([]);
      expect(await stock(request)).toEqual({ lamp: 5, shade: 8, bulb: 50 });
    });
  }

  test('refuses a body that is not JSON', async ({ request }) => {
    const res = await request.post('/api/orders', { data: Buffer.from('not json') });
    await expectRefused(res, 400, 'The order could not be read.');
  });

  test('refuses more than is in stock without taking any of the order', async ({ request }) => {
    const res = await order(request, [{ sku: 'bulb', qty: 2 }, { sku: 'lamp', qty: 6 }]);
    await expectRefused(res, 409, 'Only 5 of Desk lamp left.');
    expect(await stock(request)).toEqual({ lamp: 5, shade: 8, bulb: 50 });
  });

  test('the last item can be sold, and no more', async ({ request }) => {
    await placed(request, [{ sku: 'lamp', qty: 5 }]);
    await expectRefused(await order(request, [{ sku: 'lamp', qty: 1 }]), 409, 'Only 0 of Desk lamp left.');
  });

  test('two customers ordering at once cannot oversell', async ({ page, request }) => {
    const items = [{ sku: 'lamp', qty: 3 }];
    const results = await Promise.all([order(page.request, items), order(request, items)]);

    expect(results.map((r) => r.status()).sort()).toEqual([201, 409]);
    expect((await stock(request)).lamp).toBe(2);
  });
});

test.describe('API: cancelling and packing', () => {
  test('cancelling returns the stock, only once', async ({ request }) => {
    const { id } = await placed(request, [{ sku: 'lamp', qty: 2 }]);

    const first = await cancel(request, id);
    expect(first.status()).toBe(200);
    expect(await first.json()).toMatchObject({ status: 'cancelled' });
    expect((await stock(request)).lamp).toBe(5);

    await expectRefused(await cancel(request, id), 409, 'This order can no longer be cancelled.');
    expect((await stock(request)).lamp).toBe(5);
  });

  test('a packed order cannot be cancelled', async ({ request }) => {
    const { id } = await placed(request);
    expect((await pack(request, id)).status()).toBe(200);

    await expectRefused(await cancel(request, id), 409, 'This order can no longer be cancelled.');
    expect((await myOrders(request))[0].status).toBe('packed');
    expect((await stock(request)).lamp).toBe(4);
  });

  test('a cancelled order cannot be packed', async ({ request }) => {
    const { id } = await placed(request);
    expect((await cancel(request, id)).status()).toBe(200);
    await expectRefused(await pack(request, id), 409, 'This order was cancelled.');
  });

  test('another customer cannot see or cancel my order', async ({ page, request }) => {
    const { id } = await placed(request);
    const stranger = page.request;

    expect(await myOrders(stranger)).toEqual([]);
    await expectRefused(await stranger.get(`/api/orders/${id}`), 404, 'There is no such order.');
    await expectRefused(await cancel(stranger, id), 404, 'There is no such order.');
    expect((await myOrders(request))[0].status).toBe('received');
  });

  // Expected to fail today: any visitor can pack any order.
  test('another customer cannot pack my order', async ({ page, request }) => {
    const { id } = await placed(request);
    const res = await pack(page.request, id);

    expect(res.ok(), `a stranger's pack request returned ${res.status()}`).toBe(false);
    expect((await myOrders(request))[0].status).toBe('received');
  });
});

test.describe('page', () => {
  test.use({ now: '2026-03-05T10:00:00Z' });

  const box = (page) => page.getByRole('region', { name: 'Order' });
  const place = (page) => page.getByRole('button', { name: 'Place order' }).click();
  const cancelButton = (page) => page.getByRole('button', { name: 'Cancel order' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('ordering shows the number, total and date', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1');
    await page.getByLabel('Glass shade').fill('1');
    await place(page);

    await expect(box(page).getByRole('heading')).toHaveText(/^Order \d+ received$/);
    const [made] = await myOrders(page.request);
    await expect(box(page).getByRole('heading')).toHaveText(`Order ${made.id} received`);
    await expect(box(page).getByText('Total 59.99')).toBeVisible();
    await expect(box(page).getByText('Placed on 5 March')).toBeVisible();
    expect(made.items).toEqual([{ sku: 'lamp', qty: 1 }, { sku: 'shade', qty: 1 }]);
  });

  test('all three products can be ordered, with a coupon typed with spaces', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1');
    await page.getByLabel('Glass shade').fill('1');
    await page.getByLabel('Warm bulb').fill('2');
    await page.getByLabel('Coupon').fill('  WELCOME10 ');
    await place(page);

    // 69.99 - 7.00, shipped free
    await expect(box(page).getByText('Total 62.99')).toBeVisible();
  });

  test('an error is shown, and cleared by the next successful order', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1');
    await page.getByLabel('Coupon').fill('NOPE');
    await place(page);
    await expect(page.getByRole('alert')).toHaveText(UNKNOWN_COUPON);
    await expect(box(page)).toBeHidden();

    await page.getByLabel('Coupon').fill('');
    await place(page);
    await expect(box(page)).toBeVisible();
    await expect(page.getByRole('alert')).toBeEmpty();
  });

  test('an empty order is explained', async ({ page }) => {
    await place(page);
    await expect(page.getByRole('alert')).toHaveText('Choose at least one product.');
    await expect(box(page)).toBeHidden();
  });

  test('running short of stock is explained', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('6');
    await place(page);
    await expect(page.getByRole('alert')).toHaveText('Only 5 of Desk lamp left.');
    await expect(box(page)).toBeHidden();
  });

  test('a received order can be cancelled', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('2');
    await place(page);
    await cancelButton(page).click();

    await expect(box(page).getByRole('heading')).toHaveText(/^Order \d+ cancelled$/);
    await expect(cancelButton(page)).toBeHidden();
    expect((await stock(page.request)).lamp).toBe(5);
  });

  test('cancelling an order packed in the meantime is refused', async ({ page }) => {
    await page.getByLabel('Desk lamp').fill('1');
    await place(page);
    await expect(box(page)).toBeVisible();

    const [made] = await myOrders(page.request);
    expect((await pack(page.request, made.id)).status()).toBe(200);
    await cancelButton(page).click();

    await expect(page.getByRole('alert')).toHaveText('This order can no longer be cancelled.');
    expect((await myOrders(page.request))[0].status).toBe('packed');
  });
});
```

I haven't run these tests; I wrote them from the code. I expect one to fail: **`another customer cannot pack my order`**.

**Fix first: anyone can pack any order.** `POST /api/orders/:id/pack` has no permission check, and order numbers are sequential. A stranger can therefore stop other customers from cancelling, and the response shows them the order's items and total. If packing is a staff action, it needs staff authentication. The two tests that pack an order as its owner will then need staff credentials.

**Gap in the page: cancelling is easily lost.** The ticket says customers can cancel until the order is packed, but the page only offers this for the order just placed. After a reload or a second order, the earlier one can't be cancelled from the page, although `GET /api/orders` could supply it. I wrote no test for this, so please decide whether it's in scope.

**Questions for the ticket owner:**
- **Free shipping:** is the 50.00 counted before or after the coupon? The code counts after, so a 50.00 basket with WELCOME10 pays shipping. The tests lock that in.
- **Order date:** the page shows the UTC date, without a year. Near midnight, a customer elsewhere may see yesterday's or tomorrow's date. Which time zone should the shop use?
- **WELCOME10:** it can be used on every order. Is it meant for first orders only?