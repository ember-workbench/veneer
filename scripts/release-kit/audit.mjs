#!/usr/bin/env node
//
// Audit trusted publishing: for each package, did its latest version come through OIDC?
//
//   node scripts/release-kit/audit.mjs [--check] [--json FILE]          this repo
//   node audit.mjs --family family.json --local DIR [--check] [--json FILE]
//   node audit.mjs --family family.json --github [--secrets] [--check] [--json FILE]
//
//   --family   the tools of ember-workbench/footer/family.json: audit each of them
//   --local    read the checkouts at DIR/<slug> (for example ~/dev)
//   --github   read each repo on GitHub (the default branch), with GITHUB_TOKEN when it is set
//   --secrets  also list the Actions secrets and the environments of each repo. It needs a
//              GITHUB_TOKEN that can read them (an admin of the repo); without one, the
//              secrets are "not checked".
//   --check    exit 1 when a package is not done or a repo has a token or bootstrap-publish.yml
//   --json     write the result as JSON (audit.json for the Workbench page)
//
// Part of the Ember Workbench release kit (see README.md next to this file). A package is done
// when its latest version came through OIDC: npm shows the trusted publisher and provenance, and
// PyPI and RubyGems.org show an attestation. The audit cannot see the trust settings or the
// "disallow tokens" setting of npm: `npm trust list <package>` (with your login) shows them.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  CONFIG,
  WORKFLOW,
  compareVersions,
  findRoot,
  gemspecName,
  normalize,
  npmLatest,
  npmWorkspace,
  publicPackages,
  pypiLatest,
  pyprojectName,
  pyprojectVersion,
  rubygemsLatest,
} from './registry.mjs'

/** The names of secrets that publish with a token. */
export const TOKEN_SECRET = /NPM_TOKEN|NODE_AUTH_TOKEN|PYPI|RUBYGEMS|GEM_HOST/i
const BOOTSTRAP = '.github/workflows/bootstrap-publish.yml'
const KIT_LOCK = 'scripts/release-kit/lock.json'

/** A repo on the disk. `read` gives null for a file that is not there. */
export function localSource(dir) {
  return {
    read: path => (existsSync(join(dir, path)) ? readFileSync(join(dir, path), 'utf8') : null),
    list: path => {
      const full = join(dir, path)
      return existsSync(full) ? readdirSync(full, { withFileTypes: true }).filter(e => e.isDirectory() || e.isFile()).map(e => e.name) : []
    },
  }
}

/** A repo on GitHub: one call for the tree of files, then the raw text of each file. */
export function githubSource(repo, { fetch, token = null, ref = 'HEAD' }) {
  const headers = { accept: 'application/vnd.github+json', ...(token && { authorization: `Bearer ${token}` }) }
  let tree = null
  const paths = async () => {
    if (tree) return tree
    const res = await fetch(`https://api.github.com/repos/${repo}/git/trees/${ref}?recursive=1`, { headers })
    if (!res.ok) throw new Error(`the tree of ${repo} returned ${res.status}`)
    tree = new Set((await res.json()).tree.map(entry => entry.path))
    return tree
  }
  return {
    preload: paths,
    read: async path => {
      if (!(await paths()).has(path)) return null
      const res = await fetch(`https://raw.githubusercontent.com/${repo}/${ref}/${path}`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      })
      if (!res.ok) throw new Error(`${repo}/${path} returned ${res.status}`)
      return res.text()
    },
    list: async path => {
      const prefix = path.endsWith('/') ? path : `${path}/`
      const names = new Set()
      for (const p of await paths()) if (p.startsWith(prefix)) names.add(p.slice(prefix.length).split('/')[0])
      return [...names]
    },
  }
}

/** Runs `fn` on each item, at most `limit` at a time, and keeps the order. */
async function pool(items, limit, fn) {
  const out = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

/** The version of a gem: a literal in the gemspec, or VERSION in the file it requires. */
async function gemVersion(source, gemspecPath, text) {
  const literal = /\.version\s*=\s*["']([^"']+)["']/.exec(text)?.[1]
  if (literal) return literal
  for (const [, rel] of text.matchAll(/require_relative\s+["']([^"']+)["']/g)) {
    const file = posix.normalize(posix.join(posix.dirname(gemspecPath), `${rel.replace(/\.rb$/, '')}.rb`))
    const ruby = await source.read(file)
    const version = ruby && /VERSION\s*=\s*["']([^"']+)["']/.exec(ruby)?.[1]
    if (version) return version
  }
  return null
}

/**
 * The packages of a repo: from release-kit.json when it has one, else by convention
 * (packages/*, python/<dir>/pyproject.toml, ruby/<dir>/<name>.gemspec). The Python and Ruby
 * folders are always read, so a package that release-kit.json does not list still shows.
 */
export async function repoPackages(repo, source) {
  const configText = await source.read(CONFIG)
  const config = configText
    ? normalize(JSON.parse(configText))
    : normalize({ repo, npm: { packages: 'packages/*' } })

  const npmDirs = config.npm ? await source.list(config.npm.packagesDir) : []
  const manifests = new Map()
  for (const dir of npmDirs) manifests.set(dir, await source.read(`${config.npm.packagesDir}/${dir}/package.json`))
  const npm = publicPackages(
    npmWorkspace(config, { list: () => npmDirs, read: path => manifests.get(path.split('/').at(-2)) }),
  ).map(({ manifest }) => ({ name: manifest.name, local: manifest.version }))

  const pypi = new Map(config.pypi.map(entry => [entry.dir, { name: entry.name, dir: entry.dir }]))
  for (const dir of await source.list('python')) if (!pypi.has(`python/${dir}`)) pypi.set(`python/${dir}`, { dir: `python/${dir}` })
  for (const entry of pypi.values()) {
    const text = await source.read(`${entry.dir}/pyproject.toml`)
    if (!text) continue
    entry.name ??= pyprojectName(text)
    entry.local = pyprojectVersion(text)
  }

  const gems = new Map(config.rubygems.map(entry => [entry.dir, { name: entry.name, dir: entry.dir, gemspec: entry.gemspec }]))
  for (const dir of await source.list('ruby')) if (!gems.has(`ruby/${dir}`)) gems.set(`ruby/${dir}`, { dir: `ruby/${dir}` })
  for (const entry of gems.values()) {
    const gemspec = entry.gemspec ?? (await source.list(entry.dir)).find(name => name.endsWith('.gemspec'))
    const path = gemspec && `${entry.dir}/${gemspec}`
    const text = path && (await source.read(path))
    if (!text) continue
    entry.name ??= gemspecName(text)
    entry.local = await gemVersion(source, path, text)
  }

  return {
    config,
    hasConfig: Boolean(configText),
    npm,
    pypi: [...pypi.values()].filter(entry => entry.name && entry.local !== undefined),
    rubygems: [...gems.values()].filter(entry => entry.name && entry.local !== undefined),
  }
}

/** The secrets and environments of a repo, or null when the token cannot read them. */
export async function repoSecrets(repo, { fetch, token }) {
  if (!token) return null
  const headers = { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` }
  const get = async path => {
    const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers })
    if (res.status === 403 || res.status === 404) return null
    if (!res.ok) throw new Error(`${repo}/${path} returned ${res.status}`)
    return res.json()
  }
  const repoSecretsDoc = await get('actions/secrets')
  if (!repoSecretsDoc) return null
  const environmentsDoc = (await get('environments')) ?? { environments: [] }
  const environments = []
  for (const { name } of environmentsDoc.environments ?? []) {
    const doc = await get(`environments/${encodeURIComponent(name)}/secrets`)
    environments.push({ name, secrets: (doc?.secrets ?? []).map(s => s.name) })
  }
  return { secrets: repoSecretsDoc.secrets.map(s => s.name), environments }
}

/** The audit of one repo. */
export async function auditRepo(repo, { source, fetch, secrets = null, concurrency = 8 }) {
  const found = await repoPackages(repo, source)
  const npm = await pool(found.npm, concurrency, async pkg => ({ ...pkg, ...(await npmLatest(pkg.name, fetch)) }))
  const pypi = await pool(found.pypi, concurrency, async pkg => ({ ...pkg, ...(await pypiLatest(pkg.name, fetch)) }))
  const rubygems = await pool(found.rubygems, concurrency, async pkg => ({
    ...pkg,
    ...(await rubygemsLatest(pkg.name, fetch)),
  }))
  const result = {
    repo,
    kit: (await source.read(KIT_LOCK)) !== null,
    config: found.hasConfig,
    releaseWorkflow: (await source.read(`.github/workflows/${WORKFLOW}`)) !== null,
    bootstrap: (await source.read(BOOTSTRAP)) !== null,
    npm,
    pypi,
    rubygems,
    rubygemsOwner: found.config.rubygemsOwner ?? null,
    secrets,
  }
  Object.assign(result, judge(result))
  return result
}

/** The problems (a package not done, a token, a bootstrap file) and the warnings of a repo. */
export function judge(result) {
  const problems = []
  const warnings = []
  for (const p of result.npm) {
    if (!p.exists) problems.push(`npm ${p.name}: not on npm. Claim the name (claim.mjs), then release`)
    else if (p.stub) problems.push(`npm ${p.name}: claimed (0.0.0 stub). The next tag release publishes it`)
    else if (!p.oidc) problems.push(`npm ${p.name}: latest ${p.version} came from ${p.publisher}, not OIDC`)
    else if (!p.provenance) warnings.push(`npm ${p.name}: latest ${p.version} came through OIDC with no provenance`)
    if (p.exists && p.local && compareVersions(p.local, p.version) > 0)
      warnings.push(`npm ${p.name}: ${p.local} in the repo is newer than ${p.version} on npm`)
  }
  for (const [label, list] of [
    ['PyPI', result.pypi],
    ['RubyGems', result.rubygems],
  ]) {
    for (const p of list) {
      // RubyGems.org creates a new gem through OIDC only when the workflow names its owner.
      const owner = label === 'RubyGems' && !result.rubygemsOwner ? '. A new gem needs "rubygemsOwner" in release-kit.json' : ''
      if (!p.exists) problems.push(`${label} ${p.name}: not published${owner}`)
      else if (!p.attested) problems.push(`${label} ${p.name}: latest ${p.version} has no attestation (not OIDC)`)
      if (p.exists && p.local && compareVersions(p.local, p.version) > 0)
        warnings.push(`${label} ${p.name}: ${p.local} in the repo is newer than ${p.version} on the registry`)
    }
  }
  if (result.bootstrap) problems.push(`${BOOTSTRAP} is there: delete it`)
  if (!result.releaseWorkflow) problems.push(`.github/workflows/${WORKFLOW} is missing`)
  if (result.secrets) {
    // token.mjs writes NPM_TOKEN as a bridge until trust is set. It is still a token that can publish.
    const how = name => (name === 'NPM_TOKEN' ? 'delete it (token.mjs --remove)' : 'delete it')
    for (const name of result.secrets.secrets)
      if (TOKEN_SECRET.test(name)) problems.push(`the repo secret ${name} can publish with a token: ${how(name)}`)
    for (const env of result.secrets.environments) {
      if (env.name === 'npm-bootstrap') problems.push('the environment npm-bootstrap is there: delete it')
      for (const name of env.secrets)
        if (TOKEN_SECRET.test(name)) problems.push(`the secret ${name} of the environment ${env.name} can publish with a token: ${how(name)}`)
    }
  }
  if (!result.kit) warnings.push('the release kit is not in scripts/release-kit/')
  return { problems, warnings }
}

/** The totals of the audit. */
export function totals(results) {
  const sum = fn => results.reduce((n, r) => n + fn(r), 0)
  return {
    repos: results.length,
    npm: sum(r => r.npm.length),
    npmOidc: sum(r => r.npm.filter(p => p.exists && p.oidc).length),
    npmToken: sum(r => r.npm.filter(p => p.exists && !p.oidc && !p.stub).length),
    npmMissing: sum(r => r.npm.filter(p => !p.exists || p.stub).length),
    pypi: sum(r => r.pypi.length),
    pypiAttested: sum(r => r.pypi.filter(p => p.attested).length),
    rubygems: sum(r => r.rubygems.length),
    rubygemsAttested: sum(r => r.rubygems.filter(p => p.attested).length),
    bootstrap: sum(r => (r.bootstrap ? 1 : 0)),
    done: sum(r => (r.problems.length === 0 ? 1 : 0)),
  }
}

const short = name => name.split('/').pop()

/** "24 (1.0.0)" or "2: codegen, contract": the npm packages whose latest is not OIDC. */
function tokenCell(r) {
  const token = r.npm.filter(p => p.exists && !p.oidc && !p.stub)
  if (!token.length) return '0'
  if (token.length <= 3) return `${token.length}: ${token.map(p => short(p.name)).join(', ')}`
  const versions = [...new Set(token.map(p => p.version))]
  return `${token.length} (${versions.length <= 2 ? versions.join(', ') : 'several versions'})`
}

/** "benchdog, benchdog-django 0.1.0, manual" for a list of PyPI projects or gems. */
function registryCell(list) {
  if (!list.length) return '—'
  const groups = new Map()
  for (const p of list) {
    const key = !p.exists ? 'not published' : `${p.version}, ${p.attested ? 'OIDC' : 'manual'}`
    groups.set(key, [...(groups.get(key) ?? []), p.name])
  }
  return [...groups].map(([key, names]) => `${names.join(', ')}${key === 'not published' ? ': ' : ' '}${key}`).join('; ')
}

/** The audit as a text table, then the problems and the warnings of each repo. */
export function report(results) {
  const rows = [['Repo', 'npm public', 'Latest via OIDC', 'Latest via token', 'Not on npm', 'PyPI', 'RubyGems', 'bootstrap-publish.yml', 'Kit']]
  for (const r of results) {
    rows.push([
      r.repo.split('/')[1],
      String(r.npm.length),
      String(r.npm.filter(p => p.exists && p.oidc).length),
      tokenCell(r),
      String(r.npm.filter(p => !p.exists || p.stub).length),
      registryCell(r.pypi),
      registryCell(r.rubygems),
      r.bootstrap ? 'present' : 'deleted',
      r.kit ? 'yes' : 'no',
    ])
  }
  const t = totals(results)
  rows.push(['Total', String(t.npm), String(t.npmOidc), String(t.npmToken), String(t.npmMissing), `${t.pypi} (${t.pypiAttested} OIDC)`, `${t.rubygems} (${t.rubygemsAttested} OIDC)`, `${t.bootstrap} of ${t.repos}`, ''])
  const widths = rows[0].map((_, i) => Math.max(...rows.map(row => row[i].length)))
  const line = row => row.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()
  const out = [line(rows[0]), widths.map(w => '-'.repeat(w)).join('  '), ...rows.slice(1).map(line)]
  for (const r of results) {
    if (!r.problems.length && !r.warnings.length) continue
    out.push('', `${r.repo}${r.problems.length ? '' : ': done'}`)
    for (const p of r.problems) out.push(`  ✗ ${p}`)
    for (const w of r.warnings) out.push(`  ! ${w}`)
  }
  out.push(
    '',
    `${t.done} of ${t.repos} repos done. ${t.npmOidc} of ${t.npm} npm packages have their latest version through OIDC.`,
    results.some(r => r.secrets === null)
      ? 'Secrets: not checked (use --secrets with a GITHUB_TOKEN that can read them).'
      : 'Secrets: checked.',
    'Trust and the npm "disallow tokens" setting are not visible here: `npm trust list <package>` shows trust.',
  )
  return out.join('\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const value = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null
  const owner = value('--owner') ?? 'joegaudet'

  let repos
  if (args.includes('--family')) {
    const family = JSON.parse(readFileSync(value('--family'), 'utf8'))
    repos = family.tools.map(tool => {
      const repo = `${owner}/${tool.slug}`
      if (args.includes('--github')) return { repo, source: githubSource(repo, { fetch, token }) }
      const local = value('--local')
      if (!local) throw new Error('--family needs --local DIR or --github')
      return { repo, source: localSource(join(local, tool.slug)) }
    })
  } else {
    const root = findRoot(process.cwd())
    if (!root) {
      console.error(`audit: no ${CONFIG} in this folder or above it (use --family to audit the Workbench)`)
      process.exit(2)
    }
    const repo = JSON.parse(readFileSync(join(root, CONFIG), 'utf8')).repo
    repos = [{ repo, source: localSource(root) }]
  }

  const results = []
  for (const { repo, source } of repos) {
    const secrets = args.includes('--secrets') ? await repoSecrets(repo, { fetch, token }) : null
    results.push(await auditRepo(repo, { source, fetch, secrets }))
  }
  console.log(report(results))
  const json = value('--json')
  if (json) {
    writeFileSync(json, `${JSON.stringify({ date: new Date().toISOString(), totals: totals(results), repos: results }, null, 2)}\n`)
    console.log(`\nwrote ${json}`)
  }
  if (args.includes('--check') && results.some(r => r.problems.length)) process.exit(1)
}

