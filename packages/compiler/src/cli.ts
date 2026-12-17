#!/usr/bin/env node
// veneer-literals <rollback|check> <file or folder...> [--import-helpers]
//
// The way back to stock Ember. `rollback` writes `(array)`, `(hash)` and `(concat)` in place of
// each literal and each template string, and an accessor function for each private name
// (`this.#name`). `check` lists each file that has one.
import { readdirSync, readFileSync, statSync, writeFileSync, type Stats } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { transformModule } from './module.js'
import { LiteralError } from './scan.js'

const usage = `usage: veneer-literals <rollback|check> <file or folder...> [--import-helpers]

  rollback          Write (array), (hash) and (concat) in place of each literal and each
                    template string, and an accessor function for each private name
                    (this.#name). The files change in place. A .gjs or .gts file with a
                    template string gets "import { concat } from '@ember/helper'", and a file
                    with a path below a private name gets the import of "get".
  check             List each file that has a literal, a template string or a private name.
                    Exit 1 if a file has one.
  --import-helpers  Also add the import of "array" and "hash" from '@ember/helper' to a .gjs or
                    .gts file that needs it, for an Ember that does not have these keywords.

In a folder, the command reads each .gjs, .gts and .hbs file. It skips node_modules and dist.`

function stop(message: string): never {
  console.error(`veneer-literals: ${message}`)
  console.error(usage)
  process.exit(2)
}

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        'import-helpers': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    })
  } catch (error) {
    return stop(error instanceof Error ? error.message : String(error))
  }
}

const { values, positionals } = parse()
if (values.help) {
  console.log(usage)
  process.exit(0)
}
const [command, ...paths] = positionals
if (command !== 'rollback' && command !== 'check') {
  stop(`unknown command "${command ?? ''}"`)
}
if (paths.length === 0) {
  stop('give one or more files or folders')
}

const templates = /\.(gjs|gts|hbs)$/
const skipped = new Set(['node_modules', 'dist'])

function walk(folder: string, files: string[]): void {
  const entries = readdirSync(folder, { withFileTypes: true })
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const entry of entries) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) {
      if (!skipped.has(entry.name)) {
        walk(path, files)
      }
    } else if (entry.isFile() && templates.test(entry.name)) {
      files.push(path)
    }
  }
}

const files: string[] = []
for (const path of paths) {
  let stats: Stats
  try {
    stats = statSync(path)
  } catch {
    stop(`${path} does not exist`)
  }
  if (stats.isDirectory()) {
    walk(path, files)
  } else {
    files.push(path)
  }
}

let failed = false
let found = 0
let rewritten = 0
for (const file of files) {
  let result
  try {
    result = transformModule(readFileSync(file, 'utf8'), file, {
      importHelpers: values['import-helpers'],
    })
  } catch (error) {
    failed = true
    if (error instanceof LiteralError) {
      console.error(`${file}:${error.line}:${error.column}: ${error.reason}`)
    } else {
      console.error(`${file}: ${error instanceof Error ? error.message : String(error)}`)
    }
    continue
  }
  const [first] = result.literals
  if (!result.changed || !first) {
    continue
  }
  if (command === 'check') {
    const count = result.literals.length
    console.log(`${file}:${first.line}:${first.column}: ${count} literal${count === 1 ? '' : 's'}`)
    found += 1
  } else {
    writeFileSync(file, result.code)
    console.log(`rewrote ${file}`)
    rewritten += 1
  }
}

if (command === 'check') {
  if (found > 0) {
    console.error(`veneer-literals: run "veneer-literals rollback" to remove them.`)
  } else {
    console.log(`veneer-literals: no literals in ${files.length} files`)
  }
  process.exitCode = found > 0 || failed ? 1 : 0
} else {
  console.log(`veneer-literals: rewrote ${rewritten} of ${files.length} files`)
  process.exitCode = failed ? 1 : 0
}
