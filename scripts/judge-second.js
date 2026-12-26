import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import bugs from '../bugs/index.js'
import { broken } from './break.js'
import { ask, pool } from './claude.js'

// Gives the verdicts described in experiment/second/README.md. Finished answers are kept, so it can be stopped and started again.
const root = fileURLToPath(new URL('..', import.meta.url)), out = `${root}experiment/second/results.json`
const results = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {}, save = () => writeFileSync(out, JSON.stringify(results, null, 2) + '\n')
function run(file, shop) {
  const { stdout, stderr } = spawnSync('npx', ['playwright', 'test', file, '--reporter=json'], { cwd: root, encoding: 'utf8', maxBuffer: 1e9, env: { ...process.env, SHOP: shop ?? '' } })
  let report; try { report = JSON.parse(stdout) } catch { throw new Error(stderr || stdout) }
  const tests = new Map(), walk = (suite, path) => { for (const s of suite.specs ?? []) tests.set([...path, s.title].join(' › '), s.ok); for (const s of suite.suites ?? []) walk(s, [...path, s.title]) }
  for (const s of report.suites) walk(s, [])
  return { tests, errors: report.errors.map((e) => e.message.slice(0, 300)) }
}
function measure(id) {
  const [brief, bug] = id.split('--'), file = `tests/second/${id}.spec.js`, shop = broken(bug)
  const round = () => { const bad = run(file, shop), good = run(file); return { bad, good, differ: [...good.tests.keys()].filter((t) => good.tests.get(t) !== bad.tests.get(t)) } }
  const one = round(); let differ = one.differ
  if (differ.length) { const two = round(); differ = differ.filter((t) => two.good.tests.get(t) === one.good.tests.get(t) && two.bad.tests.get(t) === one.bad.tests.get(t)) }
  return { brief, bug, tests: one.good.tests.size, failsOnBoth: [...one.good.tests].filter(([t, ok]) => !ok && !one.bad.tests.get(t)).map(([t]) => t), errors: one.good.errors, unsteady: one.differ.length - differ.length, caught: differ.filter((t) => one.good.tests.get(t)), approved: differ.filter((t) => !one.good.tests.get(t)) }
}
const ids = readdirSync(`${root}tests/second`).map((f) => f.replace('.spec.js', '')).sort()

// npm run verify -- lost-cent   →  runs the stored tests again and compares with the stored verdicts. No model is asked.
if (process.argv[2] === '--verify') {
  for (const id of ids.filter((id) => id.includes(process.argv[3] ?? ''))) {
    const now = measure(id), same = ['caught', 'approved'].every((k) => JSON.stringify(now[k]) === JSON.stringify(results[id][k]))
    console.log(same ? 'same     ' : 'DIFFERENT', id, `caught ${now.caught.length}, approved ${now.approved.length}`); if (!same) process.exitCode = 1
  }
  process.exit()
}
for (const id of ids) {
  if (results[id]?.tests) continue
  results[id] = { ...results[id], ...measure(id) }
  save(); console.log(id, `${results[id].tests} tests, caught ${results[id].caught.length}, approved ${results[id].approved.length}`)
}
await pool(Object.keys(results).filter((id) => !('said' in results[id])).map((id) => async () => {
  const answer = readFileSync(`${root}experiment/second/answers/${id}.md`, 'utf8'), { what } = bugs.find((b) => b.name === results[id].bug)
  const reply = await ask(`A shop has this fault: ${what}.\n\nBelow is what an engineer wrote after reading its code. Did they tell the team that the code has this fault, in the text or in a code comment? A test of the right behaviour is not enough, they have to say that the code gets it wrong. If yes, answer with the one sentence that says it, copied exactly, and nothing else. If no, answer NO.\n\n----\n${answer}`, 'You read carefully and answer exactly as asked.')
  const quote = reply.trim().replace(/^["“>\s]+|["”\s]+$/g, '')
  results[id].said = quote !== 'NO' && quote.length > 15 && answer.includes(quote) ? quote : ''
  if (quote !== 'NO' && !results[id].said) results[id].quoteNotFound = quote
  save()
}), 4)
