import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

// Asks a model for tests, several times, in a new session: no project files, no memory, no tools.
// The command line tool adds the account's email address, the folder path, the operating system and the date.
// It sees the rules, the working app and the test helper. It never sees bugs/.
const root = new URL('..', import.meta.url), read = (f) => readFileSync(new URL(f, root), 'utf8')
const model = process.env.MODEL ?? 'claude-sonnet-5-6', runs = 3
const helper = read('tests/shop.js').replace(/import \{ pathToFileURL.*\n\nconst \{ createApp \}.*\n/, "import { createApp } from '../app/server.js'\n")
if (helper.includes('process.env')) throw new Error('The helper shown to the model must not mention other shops')
const block = (name, text) => `\n## ${name}\n\n\`\`\`\`\n${text.trim()}\n\`\`\`\`\n`
const prompt = read('experiment/instructions.md') + block('docs/rules.md', read('docs/rules.md')) + block('app/server.js', read('app/server.js')) + block('app/public/index.html', read('app/public/index.html')) + block('app/public/shop.js', read('app/public/shop.js')) + block('tests/shop.js', helper)
if (/bugs?\//i.test(prompt)) throw new Error('The prompt mentions the bugs')
mkdirSync(new URL('tests/ai', root), { recursive: true })
writeFileSync(new URL('experiment/prompt.md', root), prompt)

const ask = (n) => new Promise((done, fail) => {
  const child = execFile('claude', ['-p', '--model', model, '--output-format', 'json', '--tools', '', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--system-prompt', 'You are a careful test automation engineer.'],
    { cwd: mkdtempSync(`${tmpdir()}/clean-`), maxBuffer: 1e8 }, (e, out) => {
      if (e) return fail(e)
      const answer = JSON.parse(out); if (answer.is_error) return fail(new Error(answer.result))
      const code = answer.result.match(/```\w*\n([\s\S]*?)\n```/)?.[1]
      writeFileSync(new URL(`experiment/answer-${n}.md`, root), answer.result)
      if (!code) return fail(new Error(`Answer ${n} has no code block`))
      writeFileSync(new URL(`tests/ai/run-${n}.spec.js`, root), code + '\n')
      done({ run: n, models: Object.keys(answer.modelUsage ?? {}), seconds: Math.round(answer.duration_ms / 1000) })
    })
  child.stdin.end(prompt)
})
const answers = await Promise.all(Array.from({ length: runs }, (_, i) => ask(i + 1)))
writeFileSync(new URL('experiment/runs.json', root), JSON.stringify({ model, date: new Date().toISOString().slice(0, 10), answers }, null, 2) + '\n')
console.log(answers)
