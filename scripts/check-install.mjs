// The README's install line for Claude Code, run for real:
//   claude plugin install adacompact --marketplace <source>
// It runs in a throwaway settings folder (CLAUDE_CONFIG_DIR), so the settings of the person who runs it stay
// untouched. <source> is this folder unless one is given; "owner/repo" checks the install from GitHub.
//
// Then the installed copy is held against plugins/adacompact of this folder, file for file, and Claude Code's
// checker and the add-on's kit tests run on the installed copy. No session is started: a throwaway settings
// folder has no login.
//
// Run with: node scripts/check-install.mjs [source]
// Writes bench/out/install/claude-install.json (kept with: node bench/lib/keep.mjs install <day>).

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const plugin = join(root, 'plugins', 'adacompact')
const source = process.argv[2] ?? root
const version = JSON.parse(readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8')).version
const out = join(root, 'bench', 'out', 'install')

const home = mkdtempSync(join(tmpdir(), 'adacompact-install-'))
const env = { ...process.env, CLAUDE_CONFIG_DIR: home, DISABLE_AUTOUPDATER: '1' }
const quoted = word => (/^[\w\-./:\\=@+,~]+$/.test(word) ? word : `"${word}"`)
const claude = (...args) => {
  const run = spawnSync(['claude', ...args].map(quoted).join(' '), { shell: true, encoding: 'utf8', env, cwd: home, windowsHide: true })
  return { status: run.status, said: `${run.stdout ?? ''}${run.stderr ?? ''}`.trim() }
}
const short = (text, most = 230) => String(text).replace(/\s+/g, ' ').slice(-most)

const checks = []
const check = (what, ok, detail = '') => {
  checks.push({ what, ok: ok === true, detail: short(detail) })
  console.log(`${ok === true ? 'ok  ' : 'FAIL'}  install: ${what}${detail === '' ? '' : `  [${short(detail)}]`}`)
}

// Claude Code lays its own types beside an add-on it loads from a folder and marks a copy it uses: neither is the add-on's.
const notOurs = path => path.split(/[\\/]/).includes('.in_use') || /^\.claude-plugin[\\/]types([\\/]|$)/.test(path)
const filesOf = (folder, base = folder) =>
  readdirSync(folder).flatMap(name => {
    const path = join(folder, name)
    const rel = relative(base, path)
    if (notOurs(rel)) return []
    return statSync(path).isDirectory() ? filesOf(path, base) : [rel.replaceAll('\\', '/')]
  })

let about = ''
try {
  const here = claude('--version')
  about = here.said.split('\n')[0] ?? ''
  check('Claude Code is here', here.status === 0, about)

  const installed = claude('plugin', 'install', 'adacompact', '--marketplace', source)
  check('the install line of the README runs', installed.status === 0 && /Successfully installed plugin/.test(installed.said), /Successfully installed plugin: [^\n]*/.exec(installed.said)?.[0] ?? installed.said)

  const listed = claude('plugin', 'list')
  const mine = /adacompact@adacompact([\s\S]*?)(\n\s*\n|$)/.exec(listed.said)?.[1] ?? ''
  check('the add-on is listed as installed and enabled, in this version', mine.includes(`Version: ${version}`) && /enabled/.test(mine), `adacompact@adacompact ${mine}`)

  const cache = join(home, 'plugins', 'cache', 'adacompact', 'adacompact')
  const copy = existsSync(cache) ? join(cache, readdirSync(cache)[0] ?? '') : ''
  const theirs = copy === '' ? [] : filesOf(copy).sort()
  const ours = filesOf(plugin).sort()
  const differing = [
    ...ours.filter(file => !theirs.includes(file)).map(file => `missing: ${file}`),
    ...theirs.filter(file => !ours.includes(file)).map(file => `extra: ${file}`),
    ...ours.filter(file => theirs.includes(file) && !readFileSync(join(plugin, file)).equals(readFileSync(join(copy, file)))).map(file => `differs: ${file}`),
  ]
  check("the installed copy is this folder's add-on, file for file", copy !== '' && differing.length === 0, differing.length === 0 ? `${ours.length} files` : differing.slice(0, 6).join(', '))

  const valid = claude('plugin', 'validate', copy)
  check("Claude Code's checker passes on the installed copy", valid.status === 0 && /Validation passed/.test(valid.said), valid.status === 0 ? 'Validation passed' : valid.said)

  const kit = claude('plugin', 'test', copy)
  check("the add-on's kit tests pass on the installed copy", kit.status === 0 && /\b0 fail\b/.test(kit.said), /\d+ pass/.exec(kit.said)?.[0] ?? kit.said)
} catch (error) {
  check('the check ran to its end', false, String(error?.message ?? error))
} finally {
  if (basename(home).startsWith('adacompact-install-') && dirname(home) === tmpdir()) rmSync(home, { recursive: true, force: true })
}

mkdirSync(out, { recursive: true })
const result = { claude: about, platform: process.platform, source: source === root ? 'this folder' : source, results: [{ name: 'install', at: new Date().toISOString(), checks }] }
writeFileSync(join(out, 'claude-install.json'), `${JSON.stringify(result, null, 2)}\n`)
const passed = checks.filter(one => one.ok).length
console.log(`\n${passed} of ${checks.length} checks passed. The throwaway settings folder is removed.`)
if (passed !== checks.length) process.exitCode = 1
