// Eight bugs, each a small change to the working app. They were fixed before any test was written.
export default [
  { name: 'stuck-record', what: 'The screen says received, the saved order says waiting', file: 'server.js',
    find: 'orders.set(order.id, order)', put: "orders.set(order.id, { ...order, status: 'waiting' })" },
  { name: 'lost-cent', what: 'The discount is cut off instead of rounded, so a total can be one cent wrong', file: 'server.js',
    find: 'Math.round(subtotal * 0.1)', put: 'Math.floor(subtotal * 0.1)' },
  { name: 'last-item-twice', what: 'Two customers ordering at the same moment both get the last item', file: 'server.js',
    find: '    for (const i of items) products.get(i.sku).stock -= i.qty\n    await record()\n', put: '    await record()\n    for (const i of items) products.get(i.sku).stock -= i.qty\n' },
  { name: 'wrong-day', what: 'The order date is the day in London, so just after midnight in Istanbul it is a day behind', file: 'public/shop.js',
    find: "timeZone: 'Europe/Istanbul'", put: "timeZone: 'UTC'" },
  { name: 'someone-elses-order', what: 'Anyone who guesses the number can open another customer’s order', file: 'server.js',
    find: "one[2] === 'pack' ||", put: "one[2] !== 'cancel' ||" },
  { name: 'swallowed-error', what: 'The shop refuses the order and the page says nothing', file: 'public/shop.js',
    find: "$('[role=alert]').textContent = e.message", put: 'console.warn(e.message)' },
  { name: 'double-order', what: 'A double click makes two orders', file: 'public/shop.js',
    find: '  button.disabled = true\n', put: '' },
  { name: 'stock-not-returned', what: 'Cancelling does not put the items back in stock', file: 'server.js',
    find: '    for (const i of order.items) products.get(i.sku).stock += i.qty\n', put: '' },
]
