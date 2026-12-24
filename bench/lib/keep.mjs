#!/usr/bin/env node
// Copies the raw files of a test run from bench/out (not committed) into bench/results-<day>/ (committed),
// with what belongs to this machine and to its account taken out: the home folder's path, the user's name, any
// email address, and the account's own figures (how full its usage windows were, when they turn, when the login
// runs out), in the events and in the words of the add-on's own usage reading; see scrub.mjs.
// Event files (.jsonl) are kept compressed (.jsonl.gz): they are large and rarely read. Logs (.log) are left behind.
// Usage: node bench/lib/keep.mjs <folder under bench/out> <day, as 2026-12-24>

import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { withoutAccountLines, withoutUsageFigures } from './scrub.mjs'

const [, , NAME, DAY] = process.argv
if (NAME === undefined || DAY === undefined) {
  console.error('usage: node bench/lib/keep.mjs <folder under bench/out> <day>')
  process.exit(2)
}
const ROOT = resolve(import.meta.dirname, '..', '..')
const from = join(ROOT, 'bench', 'out', NAME)
const to = join(ROOT, 'bench', `results-${DAY}`, NAME)

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const home = homedir()
const user = userInfo().username
// The home folder appears with single and with doubled backslashes (inside JSON), and with forward slashes.
const homes = [home, home.replaceAll('\\', '\\\\'), home.replaceAll('\\', '/')]
// The folder this repository sits in on this machine, in the same three spellings.
const repo = resolve(import.meta.dirname, '..', '..')
const repos = [repo, repo.replaceAll('\\', '\\\\'), repo.replaceAll('\\', '/')]
const scrub = text => {
  let out = text
  for (const path of homes) out = out.replace(new RegExp(escape(path), 'gi'), '<home>')
  for (const path of repos) out = out.replace(new RegExp(escape(path), 'gi'), '<repo>')
  return out.replace(new RegExp(`\\b${escape(user)}\\b`, 'g'), '<user>').replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/g, '<email>')
}

let files = 0
const copy = (source, target) => {
  mkdirSync(target, { recursive: true })
  for (const name of readdirSync(source)) {
    const path = join(source, name)
    if (statSync(path).isDirectory()) copy(path, join(target, name))
    else if (name.endsWith('.log')) continue
    else {
      const text = withoutUsageFigures(scrub(readFileSync(path, 'utf8')))
      if (name.endsWith('.jsonl')) writeFileSync(join(target, `${name}.gz`), gzipSync(withoutAccountLines(text), { level: 9 }))
      else writeFileSync(join(target, name), text)
      files += 1
    }
  }
}
copy(from, to)
console.log(`kept ${files} file(s) in ${to}`)
