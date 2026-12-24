// Tests of the plugin as it is shipped: the files Codex runs are in step with their sources, they start
// as the plugin's own server file says, and the files of the two agent programs agree with each other.
// Run with the rest: npm test

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const plugin = join(root, 'plugins', 'adacompact')
const shipped = join(plugin, 'codex', 'dist')

const json = file => JSON.parse(readFileSync(file, 'utf8'))

/** Every file under a folder, as paths from it with forward slashes, sorted. */
const filesUnder = (folder, inside = '') =>
  readdirSync(join(folder, inside))
    .flatMap(name => {
      const path = inside === '' ? name : `${inside}/${name}`
      return statSync(join(folder, path)).isDirectory() ? filesUnder(folder, path) : [path]
    })
    .sort()

/** A file's text with Windows line ends folded, so that a checkout on any system compares equal. */
const textOf = file => readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

test('the files Codex runs are the build of the sources as they stand', () => {
  const fresh = mkdtempSync(join(tmpdir(), 'adacompact-dist-'))
  try {
    execFileSync(process.execPath, [join(root, 'scripts', 'build-codex.mjs'), '--out', fresh], { stdio: 'pipe' })
    const hint = 'the committed files are stale: run "npm run build:codex" and commit the result'
    assert.deepEqual(filesUnder(shipped), filesUnder(fresh), hint)
    for (const file of filesUnder(fresh)) assert.equal(textOf(join(shipped, file)), textOf(join(fresh, file)), `${file}: ${hint}`)
  } finally {
    rmSync(fresh, { recursive: true, force: true })
  }
})

test('the files Codex runs hold the tool server and the core, and nothing of the driver', () => {
  const files = filesUnder(shipped)
  assert.ok(files.includes('adapters/codex/src/server.js'))
  assert.ok(files.includes('plugins/adacompact/core/machine.js'))
  assert.ok(files.includes('package.json'))
  assert.deepEqual(files.filter(file => /(^|\/)(adapter|cli)\.js$/.test(file)), [])
  assert.deepEqual(files.filter(file => !file.endsWith('.js') && file !== 'package.json'), [])
  assert.equal(json(join(shipped, 'package.json')).type, 'commonjs')
})

test('the two manifests name the same plugin, and the programs name its version', () => {
  const claude = json(join(plugin, '.claude-plugin', 'plugin.json'))
  const codex = json(join(plugin, '.codex-plugin', 'plugin.json'))
  for (const field of ['name', 'version', 'description', 'license']) assert.equal(codex[field], claude[field], field)
  assert.deepEqual(codex.author, claude.author)
  assert.deepEqual(codex.keywords, claude.keywords)
  const words = readFileSync(join(root, 'adapters', 'codex', 'src', 'words.ts'), 'utf8')
  assert.ok(words.includes(`export const VERSION = '${claude.version}'`), 'adapters/codex/src/words.ts names another version')
})

test("Codex is told where its server file is, and is kept away from Claude Code's files", () => {
  const codex = json(join(plugin, '.codex-plugin', 'plugin.json'))
  assert.equal(codex.mcpServers, './codex.mcp.json')
  // Codex reads hooks/hooks.json of a plugin unless the manifest names its hooks; that file is Claude Code's.
  assert.deepEqual(codex.hooks, {})
  assert.ok(existsSync(join(plugin, 'hooks', 'hooks.json')))
  // Claude Code starts the servers of a .mcp.json at a plugin's root: the Codex server must not be there.
  assert.ok(!existsSync(join(plugin, '.mcp.json')))
  // The pictures the Codex manifest names are in the plugin folder, and so is Claude Code's icon.
  for (const file of [codex.interface.logo, codex.interface.composerIcon]) {
    assert.ok(existsSync(join(plugin, file)), `${file} is named in the Codex manifest and is not in the plugin folder`)
  }
  assert.ok(existsSync(join(plugin, '.claude-plugin', 'icon.png')))
  assert.equal(json(join(plugin, '.claude-plugin', 'plugin.json')).mcpServers, undefined)
})

test('the server file starts a file that is shipped, from the plugin folder', () => {
  const servers = json(join(plugin, 'codex.mcp.json')).mcpServers
  assert.deepEqual(Object.keys(servers), ['adacompact'])
  const server = servers.adacompact
  assert.equal(server.command, 'node')
  assert.equal(server.cwd, '.')
  assert.equal(server.args.length, 1)
  assert.ok(existsSync(join(plugin, server.args[0])), `${server.args[0]} is not in the plugin folder`)
  for (const name of ['CODEX_HOME', 'ADACOMPACT_CODEX_BIN', 'ADACOMPACT_CODEX_SOCK', 'ADACOMPACT_STATE_DIR', 'ADACOMPACT_SETTINGS']) {
    assert.ok(server.env_vars.includes(name), `${name} is read by the server and must be let through`)
  }
})

test('both marketplace files point at the one plugin folder', () => {
  const claude = json(join(root, '.claude-plugin', 'marketplace.json'))
  const codex = json(join(root, '.agents', 'plugins', 'marketplace.json'))
  assert.equal(claude.name, codex.name)
  assert.deepEqual(claude.plugins.map(entry => [entry.name, entry.source]), [['adacompact', './plugins/adacompact']])
  assert.deepEqual(codex.plugins.map(entry => [entry.name, entry.source]), [['adacompact', { source: 'local', path: './plugins/adacompact' }]])
})

test('the shipped server, started as its server file says, answers and stops when its input closes', async () => {
  const server = json(join(plugin, 'codex.mcp.json')).mcpServers.adacompact
  const home = mkdtempSync(join(tmpdir(), 'adacompact-home-'))
  const child = spawn(process.execPath, server.args, {
    cwd: join(plugin, server.cwd),
    env: { ...process.env, ADACOMPACT_STATE_DIR: join(home, 'state'), ADACOMPACT_SETTINGS: join(home, 'settings.json') },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  try {
    const answers = new Map()
    const waiting = new Map()
    let rest = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      rest += chunk
      for (let at = rest.indexOf('\n'); at >= 0; at = rest.indexOf('\n')) {
        const line = rest.slice(0, at)
        rest = rest.slice(at + 1)
        if (line.trim() === '') continue
        const message = JSON.parse(line)
        assert.equal(message.jsonrpc, '2.0')
        answers.set(message.id, message)
        waiting.get(message.id)?.(message)
      }
    })
    const ask = (id, method, params) =>
      new Promise((resolveAnswer, reject) => {
        const timer = setTimeout(() => reject(new Error(`no answer to ${method} within 10 seconds`)), 10000)
        waiting.set(id, message => {
          clearTimeout(timer)
          resolveAnswer(message)
        })
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })

    // What Codex 0.177 sends first is answered with "no such method", and Codex then falls back.
    const discovered = await ask(0, 'server/discover', {})
    assert.equal(discovered.error.code, -32601)

    const started = await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
    assert.equal(started.result.protocolVersion, '2025-06-18')
    assert.equal(started.result.serverInfo.name, 'adacompact')
    assert.equal(started.result.serverInfo.version, json(join(plugin, '.codex-plugin', 'plugin.json')).version)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)

    const listed = await ask(2, 'tools/list', {})
    assert.deepEqual(listed.result.tools.map(tool => tool.name), ['adacompact'])
    assert.deepEqual(Object.keys(listed.result.tools[0].inputSchema.properties).sort(), ['action', 'force', 'note'])

    // A call that names no conversation is refused in words, and nothing is started for it.
    const refused = await ask(3, 'tools/call', { name: 'adacompact', arguments: { action: 'usage' } })
    assert.equal(refused.result.isError, true)
    assert.match(refused.result.content[0].text, /did not say which conversation/)

    const ended = new Promise(resolveCode => child.on('exit', code => resolveCode(code)))
    child.stdin.end()
    assert.equal(await ended, 0)
    assert.ok(!existsSync(join(home, 'state')), 'a call that was refused must leave no state behind')
  } finally {
    child.kill()
    rmSync(home, { recursive: true, force: true })
  }
})
