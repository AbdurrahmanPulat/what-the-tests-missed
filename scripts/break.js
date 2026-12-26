import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import bugs from '../bugs/index.js'

// Copies the app to .broken/<name> with one bug in it, and returns the path of its server.
export function broken(name) {
  const bug = bugs.find((b) => b.name === name)
  if (!bug) throw new Error(`Unknown bug "${name}". Known: ${bugs.map((b) => b.name).join(', ')}`)
  const root = fileURLToPath(new URL('..', import.meta.url)), to = `${root}.broken/${name}`
  rmSync(to, { recursive: true, force: true }); cpSync(`${root}app`, to, { recursive: true })
  const code = readFileSync(`${to}/${bug.file}`, 'utf8')
  if (code.split(bug.find).length !== 2) throw new Error(`${name}: the line to change must appear exactly once in ${bug.file}`)
  writeFileSync(`${to}/${bug.file}`, code.replace(bug.find, () => bug.put))
  return `${to}/server.js`
}

// node scripts/break.js double-order   →  opens the shop with that bug in it
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { createApp } = await import(broken(process.argv[2]))
  createApp().listen(3000, '127.0.0.1', () => console.log(`http://127.0.0.1:3000 with ${process.argv[2]}`))
}
