import { test as base, expect } from '@playwright/test'
import { pathToFileURL } from 'node:url'

const { createApp } = await import(process.env.SHOP ? pathToFileURL(process.env.SHOP).href : '../app/server.js')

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
