// Builds the files that Codex runs: the plugin's tool server (adapters/codex/src/server.ts) and what it
// imports, the core included, compiled by the TypeScript compiler into the plugin folder. Nothing is
// bundled or rewritten: the folder mirrors the paths of the sources, so each file can be read against its source.
//
//   npm run build:codex                         into plugins/adacompact/codex/dist (the copy that is committed)
//   node scripts/build-codex.mjs --out <folder> into an empty folder of your choice (the test uses this)
//
// The repository carries the built files because a plugin is installed by copying its folder: nothing is
// built on the machine it is installed on. A test compares the committed files with a fresh build.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const shipped = join(root, 'plugins', 'adacompact', 'codex', 'dist')

const at = process.argv.indexOf('--out')
if (at > 0 && process.argv[at + 1] === undefined) {
  console.error('--out needs a folder')
  process.exit(2)
}
const out = at > 0 ? resolve(process.argv[at + 1]) : shipped

if (out === shipped) {
  // The plugin's own copy is replaced whole, so that a file whose source is gone does not stay behind.
  rmSync(shipped, { recursive: true, force: true })
} else if (existsSync(out) && readdirSync(out).length > 0) {
  // Any other folder is only ever filled, never emptied: this script removes nothing outside the plugin.
  console.error(`${out} is not empty: give an empty or a new folder`)
  process.exit(2)
}
mkdirSync(out, { recursive: true })

const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc')
execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.codex.json'), '--outDir', out], { stdio: 'inherit' })

// Says that these files are CommonJS wherever the folder is copied to, whatever a package.json above it says.
writeFileSync(join(out, 'package.json'), '{\n  "type": "commonjs"\n}\n')
