import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import bugs from '../bugs/index.js'
import { broken } from './break.js'

// Runs each set of tests on the working shop, then once per bug, and writes the table in the README.
// A test counts only if it passes twice on the working shop: a test that fails there proves nothing.
const root = fileURLToPath(new URL('..', import.meta.url))
function run(file, shop) {
  const { stdout, stderr } = spawnSync('npx', ['playwright', 'test', file, '--reporter=json'], { cwd: root, encoding: 'utf8', maxBuffer: 1e9, env: { ...process.env, SHOP: shop ?? '' } })
  let report; try { report = JSON.parse(stdout) } catch { throw new Error(stderr || stdout) }
  const tests = new Map(), walk = (suite, path) => { for (const s of suite.specs ?? []) tests.set([...path, s.title].join(' › '), s.ok); for (const s of suite.suites ?? []) walk(s, [...path, s.title]) }
  for (const s of report.suites) walk(s, [])
  return { tests, broke: report.errors.map((e) => e.message) }
}

const files = [...readdirSync(`${root}tests/ai`).sort().map((f) => `tests/ai/${f}`), ...(existsSync(`${root}tests/reviewed`) ? readdirSync(`${root}tests/reviewed`).map((f) => `tests/reviewed/${f}`) : [])].filter((f) => f.endsWith('.spec.js') && (!process.argv[2] || f.includes(process.argv[2])))
const out = `${root}experiment/results.json`, results = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {}
for (const file of files) {
  const one = run(file), two = run(file)
  const usable = [...one.tests].filter(([t, ok]) => ok && two.tests.get(t)).map(([t]) => t)
  const r = results[file] = { tests: one.tests.size, usable: usable.length, unusable: [...one.tests.keys()].filter((t) => !usable.includes(t)), errors: one.broke, caught: {} }
  for (const bug of bugs) { const { tests } = run(file, broken(bug.name)); r.caught[bug.name] = usable.filter((t) => tests.get(t) === false) }
  console.log(file, `${r.usable}/${r.tests} usable, caught ${Object.values(r.caught).filter((c) => c.length).length}/${bugs.length}`)
  writeFileSync(out, JSON.stringify(results, null, 2) + '\n')
}
