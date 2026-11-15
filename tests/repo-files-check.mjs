#!/usr/bin/env node
// Repository file check: every tracked file is a regular, non-executable
// text file (git mode 100644, no symlink, no submodule, no binary content).
// Scripts are always run through their interpreter (sh, bash, node), and the
// Dockerfiles give executables their mode with COPY --chmod=0755.
//
//   node tests/repo-files-check.mjs            the index and the working tree
//   node tests/repo-files-check.mjs --history  also every tree reachable from
//                                              any ref (git only)
// Without a .git directory (an exported tree) it walks the files instead.
import { readFileSync, readdirSync, lstatSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
let checked = 0
const utf8 = new TextDecoder('utf-8', { fatal: true })

function binaryReason(buffer) {
  if (buffer.includes(0)) return 'contains NUL bytes'
  try {
    utf8.decode(buffer)
  } catch {
    return 'is not valid UTF-8 text'
  }
  return null
}

function checkContent(label, buffer) {
  const reason = binaryReason(buffer)
  if (reason) failures.push(`${label}: binary file (${reason})`)
}

const git = (...args) => execFileSync('git', ['-C', repo, ...args], { maxBuffer: 256 * 1024 * 1024 })
const hasGit = existsSync(join(repo, '.git')) && (() => {
  try {
    git('rev-parse', '--git-dir')
    return true
  } catch {
    return false
  }
})()

if (hasGit) {
  // Index entries: "<mode> <object> <stage>\t<path>".
  for (const entry of git('ls-files', '--stage', '-z').toString('utf8').split('\0').filter(Boolean)) {
    const [meta, path] = entry.split('\t')
    const mode = meta.split(' ')[0]
    checked += 1
    if (mode !== '100644') failures.push(`${path}: git mode ${mode}, expected 100644`)
    const full = join(repo, path)
    if (!existsSync(full)) continue
    const stat = lstatSync(full)
    if (!stat.isFile()) failures.push(`${path}: not a regular file in the working tree`)
    else {
      if (stat.mode & 0o111) failures.push(`${path}: executable bit set in the working tree (mode ${(stat.mode & 0o777).toString(8)})`)
      checkContent(path, readFileSync(full))
    }
  }
  for (const path of git('ls-files', '--others', '--exclude-standard', '-z').toString('utf8').split('\0').filter(Boolean)) {
    const stat = lstatSync(join(repo, path))
    if (!stat.isFile()) failures.push(`${path}: untracked non-regular file`)
    else if (stat.mode & 0o111) failures.push(`${path}: untracked file with the executable bit set`)
    else checkContent(path, readFileSync(join(repo, path)))
  }
  if (process.argv.includes('--history')) {
    const commits = git('rev-list', '--all').toString('utf8').trim().split('\n').filter(Boolean)
    for (const commit of commits) {
      for (const line of git('ls-tree', '-r', '-z', '--full-tree', commit).toString('utf8').split('\0').filter(Boolean)) {
        const [meta, path] = line.split('\t')
        const [mode, , object] = meta.split(' ')
        if (mode !== '100644') failures.push(`${commit.slice(0, 12)}:${path}: git mode ${mode}, expected 100644`)
        else checkContent(`${commit.slice(0, 12)}:${path}`, git('cat-file', 'blob', object))
      }
    }
    console.log(`history: ${commits.length} commit trees checked`)
  }
} else {
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      if (name === '.git' || name === 'node_modules') continue
      const full = join(dir, name)
      const path = full.slice(repo.length + 1)
      const stat = lstatSync(full)
      if (stat.isDirectory()) walk(full)
      else if (!stat.isFile()) failures.push(`${path}: not a regular file`)
      else {
        checked += 1
        if (stat.mode & 0o111) failures.push(`${path}: executable bit set (mode ${(stat.mode & 0o777).toString(8)})`)
        checkContent(path, readFileSync(full))
      }
    }
  }
  walk(repo)
}

for (const message of failures) console.error(`FAIL ${message}`)
console.log(`repository file check: ${checked} files, ${failures.length} problems`)
process.exit(failures.length === 0 ? 0 : 1)
