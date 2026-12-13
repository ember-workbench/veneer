// The pure parts of the ember-source build: the patch list, the version names and the
// manifest. build.mjs and plan.mjs use them. lib.test.mjs tests them (`pnpm test`).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const PACKAGE = '@veneer-ts/ember-source'
export const UPSTREAM = 'ember-source'
/** The dist-tags of ember-source that the bot follows. */
export const TRACKED_TAGS = ['latest', 'beta', 'alpha']

/** The git tag of ember.js for an ember-source version: `7.4.2` gives `v7.4.2-ember-source`. */
export const emberTag = version => `v${version}-ember-source`

/**
 * Reads each `patches/*.patch` in name order. The text before the first `diff --git` line is
 * the header: `Upstream:` names the RFC or PR that makes the patch unnecessary, and
 * `Optional: yes` lets the build go on when the patch does not apply.
 */
export function readPatches(dir) {
  return readdirSync(dir)
    .filter(name => name.endsWith('.patch'))
    .sort()
    .map(name => parsePatch(name, readFileSync(join(dir, name), 'utf8')))
}

export function parsePatch(name, text) {
  const start = text.indexOf('diff --git ')
  if (start === -1) throw new Error(`${name}: no diff`)
  const header = text.slice(0, start)
  const upstream = /^Upstream:\s*(.+)$/m.exec(header)?.[1]
  if (!upstream) throw new Error(`${name}: the header must name the upstream RFC or PR`)
  const optional = /^Optional:\s*yes\b/im.test(header)
  const files = [...text.matchAll(/^diff --git a\/(\S+) b\//gm)].map(match => match[1])
  return { name, upstream, optional, files }
}

const PRERELEASE = /^(\d+\.\d+\.\d+)(?:-(.+))?$/

/**
 * The version of a Veneer build: the ember-source version and `veneer.N`.
 *
 *   7.4.2         gives 7.4.2-veneer.N
 *   7.5.0-beta.4  gives 7.5.0-beta.4.veneer.N
 *
 * N is one more than the highest N already published for that ember-source version.
 */
export function veneerVersion(emberVersion, published = []) {
  const match = PRERELEASE.exec(emberVersion)
  if (!match) throw new Error(`not an ember-source version: ${emberVersion}`)
  const prefix = match[2] ? `${emberVersion}.veneer.` : `${emberVersion}-veneer.`
  const builds = published
    .filter(version => version.startsWith(prefix) && /^\d+$/.test(version.slice(prefix.length)))
    .map(version => Number(version.slice(prefix.length)))
  return `${prefix}${Math.max(0, ...builds) + 1}`
}

/** The ember-source version of a Veneer build. */
export function emberVersionOf(version) {
  const match = /^(.+?)[-.]veneer\.\d+$/.exec(version)
  return match ? match[1] : undefined
}

/**
 * The ember-source versions to build: each tracked dist-tag whose version has no Veneer build
 * yet. Each version comes one time, with the first tag that points at it.
 */
export function planBuilds(distTags, published) {
  const built = new Set(published.map(emberVersionOf).filter(Boolean))
  const plan = []
  for (const tag of TRACKED_TAGS) {
    const version = distTags[tag]
    if (!version || built.has(version) || plan.some(entry => entry.version === version)) continue
    plan.push({ tag, version })
  }
  return plan
}

/** The npm dist-tag for a build: the same tag as upstream. */
export const npmTagFor = tag => tag

/**
 * The manifest of the patched package. The name and the version change. `veneer` records the
 * upstream version and the patches. Everything else stays as upstream wrote it, so the
 * exports, the files and the Ember addon entry are the same.
 */
export function rewriteManifest(manifest, { version, patches }) {
  if (manifest.name !== UPSTREAM) throw new Error(`expected ${UPSTREAM}, got ${manifest.name}`)
  return {
    ...manifest,
    name: PACKAGE,
    version,
    description: `ember-source ${manifest.version} with the Veneer patches: ${patches.map(patch => patch.name).join(', ')}.`,
    repository: {
      type: 'git',
      url: 'git+https://github.com/ember-workbench/veneer.git',
      directory: 'ember-source',
    },
    homepage: 'https://ember-workbench.dev/veneer/',
    publishConfig: { access: 'public' },
    veneer: {
      upstream: { name: UPSTREAM, version: manifest.version, tag: emberTag(manifest.version) },
      patches: patches.map(({ name, upstream }) => ({ name, upstream })),
    },
  }
}
