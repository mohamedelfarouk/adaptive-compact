// Claude Code's own checks of the add-on, in the order a fresh clone can run them:
//   1. its checker:                     claude plugin validate plugins/adacompact
//   2. the add-on's tests in its kit:   claude plugin test plugins/adacompact
//   3. the type check of the adapter against Claude Code's own types
//
// The third needs the types that Claude Code writes into plugins/adacompact/.claude-plugin/types/ once an
// interactive session has loaded the add-on from that folder. They are Claude Code's files, they change with
// its version, and they are not in this repository, so a fresh clone has none: neither the checker, nor the
// test kit, nor a session without a screen writes them (tried on 2.1.357). Then the first two checks run and
// this script says in a sentence that the third did not: a check that was skipped is never shown as passed.
//
// Run with: npm run check:plugin

import { execSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const plugin = join('plugins', 'adacompact')
const types = join(root, plugin, '.claude-plugin', 'types', 'tsconfig.json')

const run = command => {
  console.log(`\n> ${command}`)
  execSync(command, { cwd: root, stdio: 'inherit' })
}

try {
  run(`claude plugin validate ${plugin}`)
  run(`claude plugin test ${plugin}`)
  if (existsSync(types)) {
    run(`node ${join('node_modules', 'typescript', 'bin', 'tsc')} -p ${plugin} --noEmit`)
    console.log('\nThe checker, the test kit and the type check all passed.')
  } else {
    console.log(
      '\nThe checker and the test kit passed. The type check of the adapter DID NOT RUN: it needs the types that Claude Code\n' +
        `writes into ${join(plugin, '.claude-plugin', 'types')} once an interactive session has loaded the add-on from this\n` +
        `folder (its guide for add-on authors names "claude --plugin-dir ${plugin}" for that). Run this again after that.`,
    )
  }
} catch {
  // The command that failed has already said why.
  process.exitCode = 1
}
