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
    const pathname = req.url.split('?')[0], route = `${req.method} ${pathname}`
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
    try { [code, body] = await answer(req, customer) } catch (e) { if (!(e instanceof Refused)) console.error(e); code = e instanceof Refused ? e.code : 500; body = { error: e instanceof Refused ? e.message : 'Something broke on our side.' } }
    res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = process.env.PORT ?? 3000
  createApp().listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`))
}
