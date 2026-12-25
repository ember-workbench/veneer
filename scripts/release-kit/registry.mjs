// The parts of the release kit that the other scripts share: the settings of a repo
// (release-kit.json), its packages, and what npm, PyPI and RubyGems.org say about a package.
//
// The source is ember-workbench/release-kit/ in joegaudet.github.io. Each Workbench repo has a
// copy at scripts/release-kit/. Do not edit a copy: change the source, then update each repo.
//
// No function here reads the network by itself: each one takes `fetch`, so a test gives a fake.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const CONFIG = 'release-kit.json'
export const WORKFLOW = 'release.yml'
export const ENVIRONMENT = 'release'
export const NPM = 'https://registry.npmjs.org'
export const PYPI = 'https://pypi.org'
export const RUBYGEMS = 'https://rubygems.org'

/** `npm trust` needs this npm, or later. */
export const NPM_TRUST_MIN = '11.15.0'

// The settings of release-kit.json, with the default of each optional one.
const KEYS = ['repo', 'node', 'npm', 'app', 'pages', 'prebuild', 'pypi', 'rubygems', 'rubygemsOwner']
const NPM_KEYS = ['packages', 'tag', 'build', 'legalFiles']
const APP_KEYS = ['version', 'build', 'artifacts', 'os']

/** The folder with release-kit.json, from `start` up. Null when there is none. */
export function findRoot(start) {
  let root = start
  while (!existsSync(join(root, CONFIG)) && dirname(root) !== root) root = dirname(root)
  return existsSync(join(root, CONFIG)) ? root : null
}

/** The problems of a release-kit.json, one line each. Empty when it is valid. */
export function validate(config) {
  const problems = []
  if (config === null || typeof config !== 'object' || Array.isArray(config))
    return ['release-kit.json is not an object']
  for (const key of Object.keys(config))
    if (!KEYS.includes(key)) problems.push(`release-kit.json: unknown key "${key}"`)
  if (!/^[\w.-]+\/[\w.-]+$/.test(config.repo ?? ''))
    problems.push('release-kit.json: "repo" must be "owner/name"')
  if (config.node !== undefined && !/^\d+(\.\d+){0,2}$/.test(String(config.node)))
    problems.push('release-kit.json: "node" must be a Node version, such as "24" or "24.11.1"')
  const npm = config.npm
  if (npm === undefined && config.app === undefined) problems.push('release-kit.json: "npm" or "app" is missing')
  else if (npm !== undefined && (!npm || typeof npm !== 'object')) problems.push('release-kit.json: "npm" must be an object')
  else if (npm !== undefined) {
    for (const key of Object.keys(npm))
      if (!NPM_KEYS.includes(key)) problems.push(`release-kit.json: unknown key "npm.${key}"`)
    if (!(typeof npm.packages === 'string' && npm.packages.endsWith('/*') && isPath(npm.packages.slice(0, -2))))
      problems.push('release-kit.json: "npm.packages" must be a folder and "/*", such as "packages/*"')
    if ((npm.tag ?? 'fixed') !== 'fixed')
      problems.push('release-kit.json: "npm.tag" can only be "fixed" (the v* tag is the version of each package)')
    if (npm.build !== undefined && !isCommand(npm.build))
      problems.push('release-kit.json: "npm.build" must be one line of shell')
    if (npm.legalFiles !== undefined && !isNames(npm.legalFiles))
      problems.push('release-kit.json: "npm.legalFiles" must be a list of file names')
  }
  const app = config.app
  if (app !== undefined && (!app || typeof app !== 'object')) problems.push('release-kit.json: "app" must be an object')
  else if (app !== undefined) {
    for (const key of Object.keys(app))
      if (!APP_KEYS.includes(key)) problems.push(`release-kit.json: unknown key "app.${key}"`)
    if (!(isPath(app.version) && /(^|\/)package\.json$/.test(app.version)))
      problems.push('release-kit.json: "app.version" must be the path of a package.json, such as "app/package.json"')
    if (!isCommand(app.build)) problems.push('release-kit.json: "app.build" must be one line of shell')
    // The glob goes into YAML and a shell line, so only these characters.
    if (!(typeof app.artifacts === 'string' && /^[\w.*-]+(\/[\w.*-]+)*$/.test(app.artifacts) && !app.artifacts.split('/').some(part => part === '.' || part === '..')))
      problems.push('release-kit.json: "app.artifacts" must be a glob in the repo, such as "desktop/out/make/**/*"')
    if (app.os !== undefined && !(Array.isArray(app.os) && app.os.length > 0 && app.os.every(os => typeof os === 'string' && /^[\w.-]+$/.test(os))))
      problems.push('release-kit.json: "app.os" must be a list of runner names, such as ["macos-latest"]')
  }
  if (config.pages !== undefined && typeof config.pages !== 'boolean')
    problems.push('release-kit.json: "pages" must be true or false')
  if (config.prebuild !== undefined && !isCommand(config.prebuild))
    problems.push('release-kit.json: "prebuild" must be one line of shell')
  for (const registry of ['pypi', 'rubygems']) {
    const list = config[registry]
    if (list === undefined) continue
    if (!Array.isArray(list)) {
      problems.push(`release-kit.json: "${registry}" must be a list`)
      continue
    }
    list.forEach((entry, i) => {
      const at = `release-kit.json: ${registry}[${i}]`
      if (!isPath(entry?.dir)) problems.push(`${at} needs a "dir" in the repo`)
      if (!/^[A-Za-z0-9][\w.-]*$/.test(entry?.name ?? '')) problems.push(`${at} needs a "name"`)
      const allowed = registry === 'rubygems' ? ['dir', 'name', 'gemspec'] : ['dir', 'name']
      for (const key of Object.keys(entry ?? {}))
        if (!allowed.includes(key)) problems.push(`${at}: unknown key "${key}"`)
      if (entry?.gemspec !== undefined && !/^[\w.-]+\.gemspec$/.test(entry.gemspec))
        problems.push(`${at}: "gemspec" must be a file name that ends in .gemspec`)
    })
  }
  // The account that owns a new gem. RubyGems.org creates a gem through a pending trusted
  // publisher only when the workflow names its owner. Give the ID, not the handle: a handle can
  // change and come back on another account.
  const owner = config.rubygemsOwner
  if (owner !== undefined) {
    if (!/^\d+$/.test(String(owner)))
      problems.push(
        'release-kit.json: "rubygemsOwner" must be the ID of a RubyGems.org account (digits, on the page of its pending trusted publishers)',
      )
    if (!Array.isArray(config.rubygems) || config.rubygems.length === 0)
      problems.push('release-kit.json: "rubygemsOwner" needs a gem in "rubygems"')
  }
  return problems
}

// A relative path in the repo, with no `.` or `..` part.
const isPath = value =>
  typeof value === 'string' &&
  value.split('/').every(part => /^[\w.-]+$/.test(part) && part !== '.' && part !== '..')

// One line with no character that would end a YAML scalar or start a comment by surprise.
const isCommand = value => typeof value === 'string' && value.trim() !== '' && !/[\n\r]/.test(value)
const isNames = value =>
  Array.isArray(value) && value.every(name => typeof name === 'string' && /^[\w.-]+$/.test(name))

/** The settings with the defaults filled in. Throws on an invalid file. */
export function normalize(config) {
  const problems = validate(config)
  if (problems.length) throw new Error(problems.join('\n'))
  return {
    repo: config.repo,
    slug: config.repo.split('/')[1],
    node: String(config.node ?? '24'),
    npm: config.npm
      ? {
          packages: config.npm.packages,
          packagesDir: config.npm.packages.replace(/\/\*$/, ''),
          tag: 'fixed',
          build: config.npm.build ?? 'pnpm build',
          legalFiles: config.npm.legalFiles ?? [],
        }
      : null,
    pages: config.pages ?? false,
    prebuild: config.prebuild ?? null,
    pypi: config.pypi ?? [],
    rubygems: (config.rubygems ?? []).map(gem => ({ gemspec: `${gem.name}.gemspec`, ...gem })),
    app: config.app ? { ...config.app, os: config.app.os ?? ['ubuntu-latest'] } : null,
    rubygemsOwner: config.rubygemsOwner === undefined ? null : String(config.rubygemsOwner),
  }
}

/** The settings of the repo at `root`. */
export const readConfig = root => normalize(JSON.parse(readFileSync(join(root, CONFIG), 'utf8')))

/**
 * Every workspace package under the npm folder, private ones included, as { dir, manifest }.
 * `read(path)` and `list(path)` read the repo; the defaults read the disk under `root`.
 */
export function npmWorkspace(config, { root, read, list } = {}) {
  read ??= path => readFileSync(join(root, path), 'utf8')
  list ??= path => (existsSync(join(root, path)) ? readdirSync(join(root, path)) : [])
  if (!config.npm) return [] // an app repo has no npm package
  const base = config.npm.packagesDir
  const out = []
  for (const dir of list(base).sort()) {
    let text
    try {
      text = read(`${base}/${dir}/package.json`)
    } catch {
      continue // a folder with no package.json (a stray build folder) is not a package
    }
    if (text === null || text === undefined) continue
    out.push({ dir: `${base}/${dir}`, manifest: JSON.parse(text) })
  }
  return out
}

/** The public packages: the ones that publish. */
export const publicPackages = workspace => workspace.filter(({ manifest }) => !manifest.private)

// ---------------------------------------------------------------------------------------------
// Versions

/** Compares two versions of the form 1.2.3 (a prerelease sorts before its release). */
export function compareVersions(a, b) {
  const parse = v => {
    const [core, pre = null] = String(v).split(/-(.*)/s)
    return { parts: core.split('.').map(n => Number.parseInt(n, 10) || 0), pre }
  }
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < Math.max(x.parts.length, y.parts.length); i++) {
    const d = (x.parts[i] ?? 0) - (y.parts[i] ?? 0)
    if (d) return Math.sign(d)
  }
  if (x.pre === y.pre) return 0
  if (x.pre === null) return 1
  if (y.pre === null) return -1
  return x.pre < y.pre ? -1 : 1
}

/** The static version in a pyproject.toml ([project] version = "..."), or null. */
export function pyprojectVersion(text) {
  const project = /^\[project\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text)?.[1] ?? ''
  return /^version\s*=\s*["']([^"']+)["']/m.exec(project)?.[1] ?? null
}

/** The name in a pyproject.toml ([project] name = "..."), or null. */
export function pyprojectName(text) {
  const project = /^\[project\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text)?.[1] ?? ''
  return /^name\s*=\s*["']([^"']+)["']/m.exec(project)?.[1] ?? null
}

/** The name in a gemspec (spec.name = "..."), or null. */
export const gemspecName = text => /\.name\s*=\s*["']([^"']+)["']/.exec(text)?.[1] ?? null

/** A Python name as the file names of its sdist and wheel spell it (PEP 427, PEP 625). */
export const pythonFileName = name => name.replace(/[-_.]+/g, '_').toLowerCase()

/**
 * The name and version of a built Python file (a wheel or an sdist), given the names that the
 * repo publishes. Null when the file belongs to none of them.
 */
export function parsePythonFile(file, names) {
  const lower = file.toLowerCase()
  for (const name of names) {
    for (const prefix of [`${pythonFileName(name)}-`, `${name.toLowerCase()}-`]) {
      if (!lower.startsWith(prefix)) continue
      const rest = file.slice(prefix.length)
      const version = rest.endsWith('.tar.gz')
        ? rest.slice(0, -'.tar.gz'.length)
        : rest.endsWith('.whl')
          ? rest.split('-')[0]
          : null
      if (version && /^\d/.test(version)) return { name, version }
    }
  }
  return null
}

/** The name and version of a built gem (name-1.2.3.gem), given the gem names of the repo. */
export function parseGemFile(file, names) {
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const match = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d[^-]*)\\.gem$`).exec(
      file,
    )
    if (match) return { name, version: match[1] }
  }
  return null
}

// ---------------------------------------------------------------------------------------------
// Registries

const json = async (fetch, url) => {
  const res = await fetch(url, { headers: { accept: 'application/json' } })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`${url} returned ${res.status}`)
  return res.json()
}

const encodeNpm = name => name.replace('/', '%2f')

/**
 * What npm says about the latest version of a package:
 *   { exists: false } for a name that was never published, or
 *   { exists, version, versions, oidc, provenance, stub, publisher }.
 * `oidc` is true when the latest version came through trusted publishing.
 */
export async function npmLatest(name, fetch) {
  const doc = await json(fetch, `${NPM}/${encodeNpm(name)}`)
  if (!doc || !doc.versions) return { exists: false }
  const version = doc['dist-tags']?.latest
  const manifest = doc.versions[version] ?? {}
  const user = manifest._npmUser ?? {}
  return {
    exists: true,
    version,
    versions: Object.keys(doc.versions),
    oidc: Boolean(user.trustedPublisher),
    provenance: Boolean(manifest.dist?.attestations?.provenance),
    // A deprecated 0.0.0 is the stub of claim.mjs: the name waits for its first real release.
    stub: version === '0.0.0' && Boolean(manifest.deprecated),
    publisher: user.trustedPublisher ? `oidc:${user.trustedPublisher.id}` : (user.name ?? 'unknown'),
  }
}

/** The versions of an npm package on the registry (empty for a name that was never published). */
export async function npmVersions(name, fetch) {
  const doc = await json(fetch, `${NPM}/${encodeNpm(name)}`)
  return Object.keys(doc?.versions ?? {})
}

/**
 * What PyPI says about the latest version of a project:
 *   { exists: false }, or { exists, version, files, attested }.
 * `attested` is true when each file of the latest version has a PyPI provenance (a trusted
 * publisher uploaded it with an attestation).
 */
export async function pypiLatest(name, fetch) {
  const doc = await json(fetch, `${PYPI}/pypi/${name}/json`)
  if (!doc) return { exists: false }
  const version = doc.info.version
  const files = (doc.urls ?? []).map(file => file.filename)
  let attested = files.length > 0
  for (const file of files) {
    const provenance = await json(fetch, `${PYPI}/integrity/${name}/${version}/${file}/provenance`)
    if (!provenance?.attestation_bundles?.length) attested = false
  }
  return { exists: true, version, files, attested }
}

/** True when PyPI has this version of the project. */
export const pypiHas = async (name, version, fetch) =>
  (await json(fetch, `${PYPI}/pypi/${name}/${version}/json`)) !== null

/**
 * What RubyGems.org says about the latest version of a gem:
 *   { exists: false }, or { exists, version, attested }.
 * `attested` is true when the version has a Sigstore attestation.
 */
export async function rubygemsLatest(name, fetch) {
  const doc = await json(fetch, `${RUBYGEMS}/api/v1/gems/${name}.json`)
  if (!doc) return { exists: false }
  const version = doc.version
  const attestations = await json(fetch, `${RUBYGEMS}/api/v1/attestations/${name}-${version}.json`)
  return { exists: true, version, attested: Array.isArray(attestations) && attestations.length > 0 }
}

/** True when RubyGems.org has this version of the gem. */
export const rubygemsHas = async (name, version, fetch) =>
  (await json(fetch, `${RUBYGEMS}/api/v2/rubygems/${name}/versions/${version}.json`)) !== null
