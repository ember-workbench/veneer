// The versions of ember-source that the codemod reads: a small part of semver, enough for a
// lower bound of a range.

export interface Version {
  major: number
  minor: number
  patch: number
  /** The text after "-", or "". */
  prerelease: string
  text: string
}

const VERSION =
  /^v?(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/** Reads a version, with no build metadata. A missing or "x" part is 0: `7.x` is 7.0.0. */
export function parseVersion(text: string): Version | null {
  const match = VERSION.exec(text.trim())
  if (!match) return null
  const part = (value: string | undefined) =>
    value === undefined || /[xX*]/.test(value) ? 0 : Number(value)
  const major = Number(match[1])
  const minor = part(match[2])
  const patch = part(match[3])
  const prerelease = match[4] ?? ''
  return {
    major,
    minor,
    patch,
    prerelease,
    text: `${major}.${minor}.${patch}${prerelease ? `-${prerelease}` : ''}`,
  }
}

/** `true` when the version is `major.minor.patch` or later. A prerelease comes before its release. */
export function atLeast(version: Version, major: number, minor: number, patch = 0): boolean {
  const order = [version.major - major, version.minor - minor, version.patch - patch].find(
    difference => difference !== 0,
  )
  if (order !== undefined) return order > 0
  return version.prerelease === ''
}

function compare(a: Version, b: Version): number {
  const order = [a.major - b.major, a.minor - b.minor, a.patch - b.patch].find(d => d !== 0)
  if (order !== undefined) return order
  if (a.prerelease === b.prerelease) return 0
  if (a.prerelease === '') return 1
  if (b.prerelease === '') return -1
  return a.prerelease < b.prerelease ? -1 : 1
}

/** The lowest version of one set of a range (the text between two "||"), or `null`. */
function setBound(set: string): Version | null {
  const words = set.trim().split(/\s+/)
  const first = words[0] ?? ''
  // ">= 7.1" has a space after the operator.
  const spaced = /^(>=|=|\^|~)?$/.test(first)
  const token = spaced ? (words[1] ?? '') : first
  const version = /^(\^|~|>=|=)?(.*)$/.exec(token)
  if (!version || /^[<>]/.test(token.replace(/^>=/, ''))) return null
  return parseVersion(version[2]!)
}

/**
 * The lowest version that a dependency range permits, or `null` when the range has no lower
 * bound that the codemod can read (`*`, a tag, a path or a URL).
 */
export function lowerBound(range: string): Version | null {
  const text = range.trim()
  const alias = veneerAliasVersion(text)
  if (alias) return parseVersion(alias)
  const npm = /^npm:(?:@[^/@]+\/)?[^@]+@(.+)$/.exec(text)
  if (npm) return lowerBound(npm[1]!)
  let lowest: Version | null = null
  for (const set of text.split('||')) {
    const bound = setBound(set)
    if (!bound) return null
    if (!lowest || compare(bound, lowest) < 0) lowest = bound
  }
  return lowest
}

const VENEER_ALIAS = /^npm:@veneer-ts\/ember-source@(.+?)[-.]veneer\.\d+$/

/** The npm alias of the Veneer build of an ember-source version (see ember-source/lib.mjs). */
export function veneerAlias(version: string): string {
  const separator = version.includes('-') ? '.' : '-'
  return `npm:@veneer-ts/ember-source@${version}${separator}veneer.1`
}

/** The ember-source version of a Veneer alias, or `null` for a range that is not one. */
export function veneerAliasVersion(range: string): string | null {
  return VENEER_ALIAS.exec(range.trim())?.[1] ?? null
}
