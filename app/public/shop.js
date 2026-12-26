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
  const doubleClick = new Promise((over) => setTimeout(over, 500)) // the longest a second click still belongs to the first
  await attempt(async () => show(await call('/api/orders', { items, coupon: form.coupon.value.trim() || undefined })))
  await doubleClick
  button.disabled = false
})
cancel.addEventListener('click', () => attempt(async () => show(await call(`/api/orders/${current.id}/cancel`, {}))))

await attempt(async () => {
  for (const p of await call('/api/products')) {
    const label = document.createElement('label'), input = document.createElement('input')
    input.type = 'number'; input.dataset.sku = p.sku; label.append(p.name, input); $('#products').append(label)
  }
})
