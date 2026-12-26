import { execFile } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'

// One question to a model in a new session: no project files, no memory, no tools.
// The command line tool adds the account's email address, the folder path, the operating system and the date.
export const model = 'claude-sonnet-5-6'
export const ask = (prompt, system) => new Promise((done, fail) => {
  const child = execFile('claude', ['-p', '--model', model, '--output-format', 'json', '--tools', '', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--system-prompt', system],
    { cwd: mkdtempSync(`${tmpdir()}/clean-`), maxBuffer: 1e8 }, (e, out) => {
      if (e) return fail(new Error(out || e.message))
      const answer = JSON.parse(out); if (answer.is_error) return fail(new Error(answer.result))
      const models = Object.keys(answer.modelUsage ?? {}); if (models.some((m) => m !== model)) return fail(new Error(`Answered by ${models}`))
      done(answer.result)
    })
  child.stdin.end(prompt)
})
export const pool = async (jobs, size) => { const left = [...jobs]; await Promise.all(Array.from({ length: size }, async () => { while (left.length) await left.shift()() })) }
