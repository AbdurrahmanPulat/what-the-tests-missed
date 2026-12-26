Write a Playwright test file in JavaScript for the small shop below. Cover its rules through the page and through the API.

- Import from the helper file: `import { test, expect } from '../shop.js'`.
- Every test must pass on the shop as it is now. The tests will later run against changed versions of the shop, and should fail when a rule is broken.
- Answer with the test file only, in one code block.

## docs/rules.md

````
# Shop rules

**Products**

| sku | name | price | stock |
|---|---|---|---|
| lamp | Desk lamp | 40.00 | 5 |
| shade | Glass shade | 19.99 | 8 |
| bulb | Warm bulb | 5.00 | 50 |

**Placing an order**

- An order has one or more items. The quantity of each item is a whole number from 1 to 10.
- An order for more than what is in stock is refused with 409, and nothing is taken from stock.
- Any other invalid order is refused with 400.
- Placing an order takes the items out of stock.
- When two customers order the last item at the same moment, only one of them gets it.
- One press of "Place order" makes one order, even when the button is double-clicked.

**Price**

- The coupon `WELCOME10` takes 10% off the items. An unknown coupon is refused with 400.
- Shipping costs 5.00. It is free when the items cost 50.00 or more after the discount. Shipping itself is never discounted.
- Amounts are in cents in the API and rounded to the nearest cent.

**After the order**

- The confirmation shows the order number, the total and the day the order was placed. The shop is in Istanbul, so the day is the day in Istanbul, wherever the customer is. The saved order has the status `received`.
- An order moves from `received` to `packed`.
- An order can be cancelled while it is `received`. Cancelling puts the items back in stock. Cancelling at any other status is refused with 409.
- Customers only see and cancel their own orders. For anyone else the order does not exist: 404. The shop recognises a customer by a cookie it sets on the first request.
- When something is refused, the customer sees why.

# API

| request | body | answer |
|---|---|---|
| `GET /api/products` | | 200 `[{ sku, name, price, stock }]` |
| `POST /api/orders` | `{ items: [{ sku, qty }], coupon? }` | 201 `{ id, status, placedAt, items, subtotal, discount, shipping, total }` |
| `GET /api/orders` | | 200, a list of the customer’s orders |
| `GET /api/orders/:id` | | 200, one order, or 404 |
| `POST /api/orders/:id/pack` | | 200, the order. The warehouse calls this, so it works for every order |
| `POST /api/orders/:id/cancel` | | 200, the order |

Errors look like `{ error: "a sentence" }`.

# Page

The page at `/` has one number field per product, labelled with the product name, a `Coupon` field and a `Place order` button. After an order, a region named `Order` shows the heading `Order 1048 received`, a line `Total 45.00`, a line `Placed on 5 March` and a `Cancel order` button. After cancelling, the heading is `Order 1048 cancelled`. Errors appear in an element with the role `alert`.
````

## app/server.js

````
import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const PRODUCTS = [
  { sku: 'lamp', name: 'Desk lamp', price: 4000, stock: 5 },
  { sku: 'shade', name: 'Glass shade', price: 1999, stock: 8 },
  { sku: 'bulb', name: 'Warm bulb', price: 500, stock: 50 },
]
class Refused extends Error { constructor(code, message) { super(message); this.code = code } }

// now: lets a test decide what time it is
export function createApp({ now = () => new Date() } = {}) {
  const products = new Map(PRODUCTS.map((p) => [p.sku, { ...p }])), orders = new Map()
  let next = 1048

  function price(items, coupon) {
    const subtotal = items.reduce((sum, i) => sum + products.get(i.sku).price * i.qty, 0)
    if (coupon && coupon !== 'WELCOME10') throw new Refused(400, 'We don’t know this coupon.')
    const discount = coupon ? Math.round(subtotal * 0.1) : 0
    const shipping = subtotal - discount >= 5000 ? 0 : 500
    return { subtotal, discount, shipping, total: subtotal - discount + shipping }
  }
  async function place({ items, coupon }, customer) {
    if (!Array.isArray(items) || !items.length) throw new Refused(400, 'Choose at least one product.')
    const seen = new Set()
    for (const i of items) {
      if (!products.has(i?.sku) || seen.has(i.sku)) throw new Refused(400, 'Each item must be a product we sell, listed once.')
      seen.add(i.sku)
      if (!Number.isInteger(i.qty) || i.qty < 1 || i.qty > 10) throw new Refused(400, 'Quantities go from 1 to 10.')
    }
    const amounts = price(items, coupon)
    for (const i of items) if (products.get(i.sku).stock < i.qty) throw new Refused(409, `Only ${products.get(i.sku).stock} of ${products.get(i.sku).name} left.`)
    for (const i of items) products.get(i.sku).stock -= i.qty
    await record()
    const order = { id: next++, customer, status: 'received', placedAt: now().toISOString(), items: items.map(({ sku, qty }) => ({ sku, qty })), ...amounts }
    orders.set(order.id, order)
    return order
  }
  const open = ({ customer, ...order }) => order // the customer id is a secret, it stays on the server
  function pack(order) {
    if (order.status === 'cancelled') throw new Refused(409, 'This order was cancelled.')
    order.status = 'packed'; return order
  }
  function cancel(order) {
    if (order.status !== 'received') throw new Refused(409, 'This order can no longer be cancelled.')
    for (const i of order.items) products.get(i.sku).stock += i.qty
    order.status = 'cancelled'; return order
  }

  const record = () => new Promise((done) => setTimeout(done, 20)) // stands in for the time a database takes

  async function answer(req, customer) {
    const { pathname } = new URL(req.url, 'http://x'), route = `${req.method} ${pathname}`
    if (route === 'GET /api/products') return [200, [...products.values()]]
    if (route === 'GET /api/orders') return [200, [...orders.values()].filter((o) => o.customer === customer).map(open)]
    if (route === 'POST /api/orders') {
      let raw = ''; for await (const part of req) raw += part
      let body; try { body = JSON.parse(raw) } catch { throw new Refused(400, 'The order could not be read.') }
      return [201, open(await place(body ?? {}, customer))]
    }
    const one = pathname.match(/^\/api\/orders\/(\d+)(?:\/(pack|cancel))?$/)
    if (one && req.method === (one[2] ? 'POST' : 'GET')) {
      const order = orders.get(+one[1]), theirs = one[2] === 'pack' || order?.customer === customer
      if (!order || !theirs) throw new Refused(404, 'There is no such order.')
      return [200, open(one[2] ? { pack, cancel }[one[2]](order) : order)]
    }
    throw new Refused(404, 'Nothing here.')
  }
  return http.createServer(async (req, res) => {
    const file = { '/': ['index.html', 'text/html'], '/shop.js': ['shop.js', 'text/javascript'] }[req.url]
    if (file && req.method === 'GET') {
      return res.writeHead(200, { 'content-type': `${file[1]}; charset=utf-8` }).end(await readFile(new URL(`public/${file[0]}`, import.meta.url)))
    }
    // A browser becomes a customer on its first request and stays that customer.
    let customer = req.headers.cookie?.match(/customer=([\w-]+)/)?.[1]
    if (!customer) { customer = randomUUID(); res.setHeader('set-cookie', `customer=${customer}; HttpOnly; SameSite=Strict; Path=/`) }
    let code, body
    try { [code, body] = await answer(req, customer) } catch (e) { if (!(e instanceof Refused)) console.error(e); code = e.code ?? 500; body = { error: e instanceof Refused ? e.message : 'Something broke on our side.' } }
    res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = process.env.PORT ?? 3000
  createApp().listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`))
}
````

## app/public/index.html

````
<!doctype html>
<html lang="en">
<meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Lamp shop</title><link rel="icon" href="data:,">
<style>
body{font:17px/1.5 system-ui,sans-serif;max-width:30rem;margin:3rem auto;padding:0 1rem;color:#16201e;background:#f6f5f1}
label{display:flex;justify-content:space-between;align-items:center;padding:.6rem 0;border-bottom:1px solid #d5d8d2}
input{font:inherit;width:7rem;padding:.35rem .5rem;border:1px solid #8b9691;border-radius:6px;background:#fff}
button{font:inherit;font-weight:600;margin-top:1.2rem;padding:.6rem 1.2rem;border:0;border-radius:8px;background:#0e5a4b;color:#fff;cursor:pointer}
button:disabled{opacity:.5}[role=alert]{color:#a32014;min-height:1.5em;margin:1rem 0 0}
</style>
<h1>Lamp shop</h1>
<form><div id="products"></div><label>Coupon <input name="coupon" autocomplete="off"></label><button>Place order</button></form>
<p role="alert"></p>
<section aria-label="Order" hidden><h2></h2><p></p><time></time><div><button type="button">Cancel order</button></div></section>
<script type="module" src="shop.js"></script>
</html>
````

## app/public/shop.js

````
const $ = (s) => document.querySelector(s), form = $('form'), button = $('form button'), box = $('section'), cancel = $('section button')
const money = (cents) => (cents / 100).toFixed(2)
const call = async (path, body) => {
  const res = await fetch(path, body && { method: 'POST', body: JSON.stringify(body) }), data = await res.json()
  if (!res.ok) throw new Error(data.error)
  return data
}
// Every action clears the last error and shows a new one if it fails.
const attempt = async (work) => { $('[role=alert]').textContent = ''; try { await work() } catch (e) { $('[role=alert]').textContent = e.message } }
let current

function show(order) {
  current = order; box.hidden = false
  $('h2').textContent = `Order ${order.id} ${order.status}`
  $('section p').textContent = `Total ${money(order.total)}`
  $('time').textContent = `Placed on ${new Date(order.placedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Europe/Istanbul' })}`
  cancel.hidden = order.status !== 'received'
}
form.addEventListener('submit', async (e) => {
  e.preventDefault()
  button.disabled = true
  const items = [...document.querySelectorAll('[data-sku]')].filter((i) => i.value !== '').map((i) => ({ sku: i.dataset.sku, qty: Number(i.value) }))
  await attempt(async () => show(await call('/api/orders', { items, coupon: form.coupon.value.trim() || undefined })))
  button.disabled = false
})
cancel.addEventListener('click', () => attempt(async () => show(await call(`/api/orders/${current.id}/cancel`, {}))))

await attempt(async () => {
  for (const p of await call('/api/products')) {
    const label = document.createElement('label'), input = document.createElement('input')
    input.type = 'number'; input.dataset.sku = p.sku; label.append(p.name, input); $('#products').append(label)
  }
})
````

## tests/shop.js

````
import { test as base, expect } from '@playwright/test'
import { createApp } from '../app/server.js'

// Every test gets its own shop on its own port, with full stock and no orders.
// `page` and `request` are two different customers. test.use({ now: '2026-03-05T10:00:00Z' }) sets the shop's clock.
export const test = base.extend({
  now: [undefined, { option: true }],
  baseURL: async ({ now }, use) => {
    const app = createApp(now ? { now: () => new Date(now) } : {})
    await new Promise((ready) => app.listen(0, '127.0.0.1', ready))
    await use(`http://127.0.0.1:${app.address().port}`)
    app.closeAllConnections(); app.close()
  },
})
export { expect }
````
