import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import bugs from '../bugs/index.js'
import { broken } from './break.js'
import { ask, pool } from './claude.js'

// Collects the 32 answers described in experiment/second/README.md. An answer that exists is never asked again.
const root = new URL('..', import.meta.url), read = (f) => readFileSync(new URL(f, root), 'utf8')
const helper = read('tests/shop.js').replace(/import \{ pathToFileURL.*\n\nconst \{ createApp \}.*\n/, "import { createApp } from '../app/server.js'\n")
if (helper.includes('process.env')) throw new Error('The helper shown to the model must not mention other shops')
const block = (name, text) => `\n## ${name}\n\n\`\`\`\`\n${text.trim()}\n\`\`\`\`\n`
for (const d of ['prompts', 'answers']) mkdirSync(new URL(`experiment/second/${d}`, root), { recursive: true })
mkdirSync(new URL('tests/second', root), { recursive: true })
const jobs = []
for (const { name } of bugs) {
  const shop = broken(name).replace(/server\.js$/, ''), code = (f) => block(`app/${f}`, readFileSync(shop + f, 'utf8'))
  for (const [brief, text] of [['rules', block('docs/rules.md', read('docs/rules.md'))], ['ticket', block('Ticket', read('experiment/second/ticket.md'))]]) {
    const prompt = read('experiment/second/instructions.md') + text + code('server.js') + code('public/index.html') + code('public/shop.js') + block('tests/shop.js', helper)
    if (/\bbugs?\b|broken/i.test(prompt)) throw new Error('The prompt gives it away')
    writeFileSync(new URL(`experiment/second/prompts/${brief}--${name}.md`, root), prompt)
    for (const n of [1, 2]) {
      const id = `${brief}--${name}--${n}`, file = new URL(`experiment/second/answers/${id}.md`, root)
      if (!existsSync(file)) jobs.push(async () => {
        try { writeFileSync(file, await ask(prompt, 'You are a careful test automation engineer.')); console.log(id) } catch (e) { console.log(id, 'NO ANSWER', e.message.slice(0, 200)) }
      })
    }
  }
}
await pool(jobs, 5)
for (const { name } of bugs) for (const brief of ['rules', 'ticket']) for (const n of [1, 2]) {
  const id = `${brief}--${name}--${n}`, file = new URL(`experiment/second/answers/${id}.md`, root)
  if (!existsSync(file)) { console.log('missing', id); process.exitCode = 1; continue }
  const code = readFileSync(file, 'utf8').match(/```\w*\n([\s\S]*?)\n```/)?.[1]
  if (code) writeFileSync(new URL(`tests/second/${id}.spec.js`, root), code + '\n'); else console.log('no code in', id)
}
