import { readFileSync, writeFileSync } from 'node:fs'
import bugs from '../bugs/index.js'

// Writes the table in the README from the stored results, so no number in it is typed by hand.
const root = new URL('..', import.meta.url), read = (f) => readFileSync(new URL(f, root), 'utf8')
const first = Object.entries(JSON.parse(read('experiment/results.json'))).filter(([f]) => f.startsWith('tests/ai/')).map(([, r]) => r), second = Object.values(JSON.parse(read('experiment/second/results.json')))
const cell = (caught, all, approved = 0) => `${caught === all ? '' : '**'}${caught} of ${all}${caught === all ? '' : '**'}${approved ? `, and ${approved} approved it` : ''}`
const of = (brief, bug) => { const r = second.filter((x) => x.brief === brief && (!bug || x.bug === bug)); return cell(r.filter((x) => x.caught.length).length, r.length, r.filter((x) => x.approved.length).length) }
const rows = bugs.map((b) => `| ${b.what} | ${cell(first.filter((r) => r.caught[b.name].length).length, first.length)} | ${of('rules', b.name)} | ${of('ticket', b.name)} |`)
const table = ['| The bug | All rules, working code | All rules, bug in the code | Short ticket, bug in the code |', '|---|---|---|---|', ...rows, `| **All answers** | ${cell(first.flatMap((r) => Object.values(r.caught)).filter((c) => c.length).length, first.length * bugs.length)} | ${of('rules')} | ${of('ticket')} |`].join('\n')
const marks = /<!-- table -->[\s\S]*?<!-- \/table -->/, readme = read('README.md')
if (!marks.test(readme)) throw new Error('README.md has no place for the table')
writeFileSync(new URL('README.md', root), readme.replace(marks, () => `<!-- table -->\n\n${table}\n\n<!-- /table -->`))
const sum = (rs, f) => rs.reduce((n, r) => n + f(r), 0), said = (b) => second.filter((r) => r.brief === b && r.said).length
console.log(table, `\n\nfirst: ${sum(first, (r) => r.tests)} tests, ${sum(first, (r) => r.usable)} usable\nsecond: ${sum(second, (r) => r.tests)} tests, ${sum(second, (r) => r.failsOnBoth.length)} fail on both, unsteady ${sum(second, (r) => r.unsteady)}\nsaid it: rules ${said('rules')}, ticket ${said('ticket')}, quotes not found ${second.filter((r) => r.quoteNotFound).length}`)
