#!/usr/bin/env node
// The Ember Workbench release kit: one way to publish for each Workbench repo, through OIDC
// trusted publishing only.
//
// The source is ember-workbench/release-kit/ in joegaudet.github.io. Each Workbench repo has a
// copy at scripts/release-kit/, and its own settings in release-kit.json at its root. Do not
// edit a copy: change the source, then update each repo. README.md tells the settings.
//
//   node scripts/release-kit/release-kit.mjs             write .github/workflows/release.yml
//   node scripts/release-kit/release-kit.mjs --check     exit 1 when the repo is not current
//   node scripts/release-kit/release-kit.mjs --from DIR  copy the kit from DIR (or a URL), then write
//
// --check fails when a file of the copy has a hand edit, when release.yml is not the one that
// the template and release-kit.json give, when release.yml is missing (the trusted publishers
// name it, so a rename breaks each one), when bootstrap-publish.yml or an old publish script is
// there, or when another workflow publishes.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CONFIG, WORKFLOW, findRoot, normalize, validate } from './registry.mjs'

/** The files of the kit, as a repo has them under scripts/release-kit/. */
export const KIT = [
  'README.md',
  'audit.mjs',
  'claim.mjs',
  'publish-plan.mjs',
  'publish.mjs',
  'registry.mjs',
  'release-kit.mjs',
  'templates/release.yml',
  'trust.mjs',
  'unpublished.mjs',
]
export const SOURCE =
  'https://raw.githubusercontent.com/joegaudet/joegaudet.github.io/master/ember-workbench/release-kit/'
const COPY = 'scripts/release-kit'
const WORKFLOWS = '.github/workflows'

// The commands that put a package on a registry. Only release.yml may run them.
export const PUBLISHES =
  /\bnpm publish\b|\bpnpm (run )?release\b|\bchangeset publish\b|scripts\/(release-kit\/)?publish\.mjs|gh-action-pypi-publish|\btwine upload\b|\bgem push\b|rubygems\/release-gem|configure-rubygems-credentials|\b(NPM_TOKEN|PYPI_TOKEN|PYPI_API_TOKEN|RUBYGEMS_API_KEY|GEM_HOST_API_KEY)\b/

// The scripts that the kit replaces. Each repo had its own copy.
const REPLACED = ['scripts/publish.mjs', 'scripts/publish-plan.mjs', 'scripts/publish-plan.test.mjs']

/**
 * The template with the settings filled in. The template has three forms of marker:
 *   @@key@@                   a value: node, build, prebuild, packagesDir, repo, appVersion,
 *                             appBuild, appArtifacts, appOs, pagesNeeds, rubygemsOwner
 *   # kit:if <flag> ... # kit:end      the lines only when the flag is set: npm, app, pages,
 *                                      prebuild, pypi, rubygems, rubygemsOwner
 *   # kit:each <list> ... # kit:end    the lines once for each entry of pypi or rubygems, with
 *                                      @@dir@@, @@name@@ and @@gemspec@@ of the entry
 */
export function render(template, config) {
  const values = {
    repo: config.repo,
    node: config.node,
    build: config.npm?.build ?? '',
    prebuild: config.prebuild ?? '',
    packagesDir: config.npm?.packagesDir ?? '',
    appVersion: config.app?.version ?? '',
    appBuild: config.app?.build ?? '',
    appArtifacts: config.app?.artifacts ?? '',
    appOs: JSON.stringify(config.app?.os ?? []),
    // The pages job runs after the npm job, or after the app job in a repo with no npm.
    pagesNeeds: config.npm ? 'npm' : 'app',
    rubygemsOwner: config.rubygemsOwner ?? '',
  }
  const flags = {
    npm: Boolean(config.npm),
    app: Boolean(config.app),
    pages: config.pages,
    prebuild: Boolean(config.prebuild),
    pypi: config.pypi.length > 0,
    rubygems: config.rubygems.length > 0,
    rubygemsOwner: Boolean(config.rubygemsOwner),
  }
  const lists = { pypi: config.pypi, rubygems: config.rubygems }

  const lines = template.split('\n')
  let i = 0
  // `depth` counts the open blocks, so a block with no end, or an end with no block, fails. A
  // block that is not written (a flag that is not set, an empty list) is read with `skip`.
  const block = (scope, depth, skip = false) => {
    const out = []
    while (i < lines.length) {
      const line = lines[i++]
      const marker = /^\s*# kit:(if|each|end)\b\s*(\S*)\s*$/.exec(line)
      if (!marker) {
        if (!skip) out.push(fill(line, scope))
        continue
      }
      const [, kind, name] = marker
      if (kind === 'end') {
        if (depth === 0) throw new Error('template: a "# kit:end" has no start')
        return out
      }
      if (kind === 'if') {
        if (!(name in flags)) throw new Error(`template: unknown flag "${name}"`)
        out.push(...block(scope, depth + 1, skip || !flags[name]))
      } else {
        if (!(name in lists)) throw new Error(`template: unknown list "${name}"`)
        const start = i
        const entries = skip ? [] : lists[name]
        if (entries.length === 0) block(scope, depth + 1, true)
        for (const entry of entries) {
          i = start
          out.push(...block({ ...scope, ...entry }, depth + 1))
        }
      }
    }
    if (depth > 0) throw new Error('template: a "# kit:if" or "# kit:each" has no "# kit:end"')
    return out
  }
  const fill = (line, scope) =>
    line.replace(/@@(\w+)@@/g, (_, key) => {
      if (!(key in scope)) throw new Error(`template: unknown value "@@${key}@@"`)
      return scope[key]
    })
  return block(values, 0).join('\n')
}

const sha = text => createHash('sha256').update(text).digest('hex')
const here = dirname(fileURLToPath(import.meta.url))

/** The folder of the kit that this repo uses: its copy, or (in the source repo) this folder. */
const kitDir = root => (existsSync(join(root, COPY, 'release-kit.mjs')) ? join(root, COPY) : here)

/** The release.yml that the template and release-kit.json give. */
export function workflow(root) {
  const config = normalize(JSON.parse(readFileSync(join(root, CONFIG), 'utf8')))
  const template = readFileSync(join(kitDir(root), 'templates/release.yml'), 'utf8')
  return render(template, config)
}

/** Writes release.yml. Returns true when it changed. */
export function write(root) {
  const file = join(root, WORKFLOWS, WORKFLOW)
  const text = workflow(root)
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return false
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  return true
}

/** The text of a workflow without its YAML comments. */
const uncommented = text =>
  text
    .split('\n')
    .map(line => line.replace(/(^|\s)#.*$/, ''))
    .join('\n')

/** The problems of the repo, one line each. Empty when the repo is current. */
export function check(root) {
  const problems = []
  const configFile = join(root, CONFIG)
  if (!existsSync(configFile)) return [`${CONFIG} is missing`]
  let config
  try {
    config = JSON.parse(readFileSync(configFile, 'utf8'))
  } catch (error) {
    return [`${CONFIG} is not JSON: ${error.message}`]
  }
  const invalid = validate(config)
  if (invalid.length) return invalid

  // The copy of the kit: each file as the lock has it.
  const lockFile = join(root, COPY, 'lock.json')
  if (!existsSync(join(root, COPY))) problems.push(`${COPY}/ is missing: run release-kit.mjs --from <kit>`)
  else if (!existsSync(lockFile)) problems.push(`${COPY}/lock.json is missing`)
  else {
    const lock = JSON.parse(readFileSync(lockFile, 'utf8'))
    for (const name of KIT) {
      const file = join(root, COPY, name)
      if (!(name in lock.files)) problems.push(`${COPY}/lock.json does not list ${name}: copy the kit again`)
      else if (!existsSync(file)) problems.push(`${COPY}/${name} is missing`)
      else if (sha(readFileSync(file)) !== lock.files[name])
        problems.push(`${COPY}/${name} has a hand edit: change the source, then copy the kit again`)
    }
  }

  // The workflow that publishes.
  const file = join(root, WORKFLOWS, WORKFLOW)
  if (!existsSync(file))
    problems.push(`${WORKFLOWS}/${WORKFLOW} is missing: each trusted publisher names this file`)
  else {
    let want = null
    try {
      want = workflow(root)
    } catch (error) {
      problems.push(String(error.message))
    }
    if (want !== null && readFileSync(file, 'utf8') !== want)
      problems.push(`${WORKFLOWS}/${WORKFLOW} is not current: run node ${COPY}/release-kit.mjs`)
  }

  // Nothing else publishes, and no token is in a workflow.
  const workflows = existsSync(join(root, WORKFLOWS)) ? readdirSync(join(root, WORKFLOWS)) : []
  for (const name of workflows) {
    if (!/\.ya?ml$/.test(name) || name === WORKFLOW) continue
    if (name === 'bootstrap-publish.yml') {
      problems.push(`${WORKFLOWS}/${name} publishes with a token: delete it (claim.mjs claims a new name)`)
      continue
    }
    if (PUBLISHES.test(uncommented(readFileSync(join(root, WORKFLOWS, name), 'utf8'))))
      problems.push(`${WORKFLOWS}/${name} publishes or names a registry token: only ${WORKFLOW} publishes`)
  }
  for (const old of REPLACED)
    if (existsSync(join(root, old))) problems.push(`${old} is replaced by ${COPY}/: delete it`)
  return problems
}

/** Copies the kit from a folder or a URL into scripts/release-kit/, and writes the lock. */
export async function copyKit(root, from) {
  const base = /^https?:/.test(from) ? (from.endsWith('/') ? from : `${from}/`) : from
  const get = async name => {
    if (!/^https?:/.test(base)) return readFileSync(join(base, name), 'utf8')
    const res = await fetch(new URL(name, base))
    if (!res.ok) throw new Error(`${new URL(name, base)} returned ${res.status}`)
    return res.text()
  }
  const lock = { source: /^https?:/.test(base) ? base : SOURCE, files: {} }
  const texts = new Map()
  for (const name of KIT) texts.set(name, await get(name)) // read all before the first write
  for (const [name, text] of texts) {
    const file = join(root, COPY, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    lock.files[name] = sha(text)
  }
  writeFileSync(join(root, COPY, 'lock.json'), `${JSON.stringify(lock, null, 2)}\n`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const root = findRoot(process.cwd())
  if (!root) {
    console.error(`release-kit: no ${CONFIG} in this folder or above it`)
    process.exit(2)
  }
  if (args[0] === '--check') {
    const problems = check(root)
    for (const p of problems) console.error(`release-kit: ${p}`)
    if (!problems.length) console.log('release-kit: ok')
    process.exit(problems.length ? 1 : 0)
  }
  if (args[0] === '--from') {
    await copyKit(root, args[1] ?? SOURCE)
    console.log(`release-kit: copied the kit to ${COPY}/`)
  } else if (args.length) {
    console.error('usage: release-kit.mjs [--check | --from <folder or URL>]')
    process.exit(2)
  }
  console.log(`release-kit: ${write(root) ? `wrote ${WORKFLOWS}/${WORKFLOW}` : 'no change'}`)
}
