#!/usr/bin/env node
//
// Set release.yml of this repo as the trusted publisher of each npm package, or lock the
// packages so that no token can publish them.
//
//   node scripts/release-kit/trust.mjs                     dry run: print the plan
//   node scripts/release-kit/trust.mjs --yes               set trust on npm
//   node scripts/release-kit/trust.mjs --lockdown [--yes]  "Require 2FA and disallow tokens"
//
//   --all              also the packages whose latest version came through OIDC (trust is
//                      most likely set on them already). With --lockdown: also the packages
//                      whose latest version did not come through OIDC.
//   --only a,b         only these package names
//   --env NAME         name a GitHub environment in the npm trust (default: none)
//
// Part of the Ember Workbench release kit (see README.md next to this file). Run it on your
// laptop: it needs npm 11.15.0 or later, your npm login and 2FA. The first call asks for 2FA.
// On the npm page, choose to skip 2FA for the next 5 minutes. npm lets about 80 packages
// through one window, with 2 seconds between calls, so the script waits 2 seconds.
//
// It also prints what to fill in on PyPI and RubyGems.org for the names in release-kit.json:
// neither has a command for it.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  ENVIRONMENT,
  NPM_TRUST_MIN,
  WORKFLOW,
  compareVersions,
  findRoot,
  npmLatest,
  npmWorkspace,
  publicPackages,
  pypiLatest,
  readConfig,
  rubygemsLatest,
} from './registry.mjs'

/** The window of one 2FA skip: about 80 packages, with 2 seconds between calls. */
export const WINDOW = 80

/** The npm arguments that set trust on one package. */
export const trustArgs = (name, config, env = null) => [
  'trust',
  'github',
  name,
  '--repo',
  config.repo,
  '--file',
  WORKFLOW,
  ...(env ? ['--env', env] : []),
  '--allow-publish',
  '--yes',
]

/** The npm arguments that refuse each token publish of one package. */
export const lockdownArgs = name => ['access', 'set', 'mfa=publish', name]

/**
 * What to do with each package, from what npm says about it:
 *   { name, action: 'trust' | 'lock' | 'skip', reason }
 */
export function planPackages(packages, latest, { lockdown = false, all = false, only = null } = {}) {
  const out = []
  for (const name of packages) {
    if (only && !only.includes(name)) continue
    const info = latest.get(name) ?? { exists: false }
    if (!info.exists) {
      out.push({ name, action: 'skip', reason: 'not on npm: claim the name first (claim.mjs)' })
    } else if (lockdown) {
      if (info.oidc || all) out.push({ name, action: 'lock', reason: `latest ${info.version}` })
      else
        out.push({
          name,
          action: 'skip',
          reason: `latest ${info.version} came from ${info.publisher}: release through OIDC first, or use --all`,
        })
    } else if (info.oidc && !all) {
      out.push({ name, action: 'skip', reason: `latest ${info.version} came through OIDC: trust is set` })
    } else {
      out.push({ name, action: 'trust', reason: `latest ${info.version} came from ${info.publisher}` })
    }
  }
  return out
}

/** The text that tells what to fill in on PyPI and RubyGems.org. */
export function registryForms(config, { pypi = new Map(), rubygems = new Map() } = {}) {
  const [owner, repo] = config.repo.split('/')
  const lines = []
  for (const { name } of config.pypi) {
    const exists = pypi.get(name)?.exists
    lines.push(
      exists
        ? `PyPI ${name}: add a trusted publisher at https://pypi.org/manage/project/${name}/settings/publishing/`
        : `PyPI ${name}: not on PyPI. Add a pending publisher at https://pypi.org/manage/account/publishing/`,
      `  ${exists ? '' : `PyPI Project Name: ${name}   `}Owner: ${owner}   Repository name: ${repo}   Workflow name: ${WORKFLOW}   Environment name: ${ENVIRONMENT}`,
    )
  }
  for (const { name } of config.rubygems) {
    const exists = rubygems.get(name)?.exists
    lines.push(
      exists
        ? `RubyGems ${name}: add a trusted publisher at https://rubygems.org/gems/${name}/trusted_publishers`
        : `RubyGems ${name}: not on RubyGems.org. Add a pending trusted publisher at https://rubygems.org/profile/oidc/pending_trusted_publishers`,
      `  ${exists ? '' : `Gem name: ${name}   `}Repository owner: ${owner}   Repository name: ${repo}   Workflow filename: ${WORKFLOW}   Environment: ${ENVIRONMENT}`,
    )
    if (!exists && !config.rubygemsOwner)
      lines.push(
        '  release-kit.json needs "rubygemsOwner": the ID of your account. RubyGems.org creates a new gem only for the owner that the workflow names.',
      )
  }
  return lines
}

const sleep = ms => new Promise(done => setTimeout(done, ms))

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const flag = name => args.includes(name)
  const value = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
  const yes = flag('--yes')
  const lockdown = flag('--lockdown')
  const all = flag('--all')
  const only = value('--only')?.split(',') ?? null
  const env = value('--env')

  const root = findRoot(process.cwd())
  if (!root) {
    console.error('trust: no release-kit.json in this folder or above it')
    process.exit(2)
  }
  const config = readConfig(root)
  const names = publicPackages(npmWorkspace(config, { root })).map(p => p.manifest.name)
  const latest = new Map()
  for (const name of names) latest.set(name, await npmLatest(name, fetch))
  const plan = planPackages(names, latest, { lockdown, all, only })
  const todo = plan.filter(p => p.action !== 'skip')
  const args0 = lockdown ? lockdownArgs : name => trustArgs(name, config, env)

  console.log(`${config.repo}: ${names.length} public npm packages`)
  for (const p of plan)
    console.log(p.action === 'skip' ? `  - ${p.name}: ${p.reason}` : `  + npm ${args0(p.name).join(' ')}`)
  console.log(`${todo.length} to ${lockdown ? 'lock' : 'trust'}, ${plan.length - todo.length} skipped`)
  if (todo.length > WINDOW)
    console.log(
      `! npm lets about ${WINDOW} packages through one 5-minute 2FA window. Use --only to split the list.`,
    )

  if (!lockdown && (config.pypi.length || config.rubygems.length)) {
    const pypi = new Map()
    const rubygems = new Map()
    for (const { name } of config.pypi) pypi.set(name, await pypiLatest(name, fetch))
    for (const { name } of config.rubygems) rubygems.set(name, await rubygemsLatest(name, fetch))
    console.log('\nPyPI and RubyGems.org have no command for this. Fill in these forms:')
    for (const line of registryForms(config, { pypi, rubygems })) console.log(line)
  }

  // npm: "A newly created trusted publisher configuration must complete its first successful
  // publish within 2 days." https://docs.npmjs.com/trusted-publishers
  const expiry =
    '\nA new trust setting expires after 2 days if no publish uses it. Push the release tag within 2 days.'
  if (!yes) {
    if (todo.length && !lockdown) console.log(expiry)
    if (todo.length) console.log('\nDry run. Add --yes to run the npm commands.')
    process.exit(0)
  }
  if (!todo.length) process.exit(0)

  const npmVersion = execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim()
  if (compareVersions(npmVersion, NPM_TRUST_MIN) < 0) {
    console.error(`npm ${npmVersion} has no \`npm trust\`. Run: npm install -g npm@^${NPM_TRUST_MIN}`)
    process.exit(1)
  }

  const failed = []
  for (const [i, p] of todo.entries()) {
    if (i > 0) await sleep(2000)
    console.log(`\n[${i + 1}/${todo.length}] ${p.name}`)
    try {
      execFileSync('npm', args0(p.name), { stdio: 'inherit' })
    } catch {
      failed.push(p.name)
    }
  }
  console.log(`\n${todo.length - failed.length} done, ${failed.length} failed`)
  if (!lockdown && todo.length > failed.length) console.log(expiry)
  if (failed.length) {
    console.log(`failed: ${failed.join(', ')}`)
    if (!lockdown) console.log('See the trust settings of a package with: npm trust list <package>')
    process.exit(1)
  }
}
