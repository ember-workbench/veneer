import { VERSION } from '@ember/version'

/**
 * The ember-source versions that the package supports. It is the peer dependency range of the
 * package. The runtime uses private APIs of Ember, and a different version of ember-source can
 * change them. CI tests ember-source 7.4.2.
 */
export const SUPPORTED_EMBER = '>=7.4.0 <7.7.0'

const LOWEST = [7, 4, 0]
const ABOVE = [7, 7, 0]

/** The ember-source version of the app is not in `SUPPORTED_EMBER`. */
export class UnsupportedEmberError extends Error {
  override name = 'UnsupportedEmberError'
  /** The ember-source version of the app. */
  readonly version: string

  constructor(version: string) {
    super(
      `@veneer-ts/engines supports ember-source ${SUPPORTED_EMBER}. This app has ember-source ${version}. ` +
        'The package uses private APIs of @ember/engine, and a different version can change them. ' +
        'Use a supported version of ember-source, or a version of @veneer-ts/engines that ' +
        `supports ember-source ${version}.`,
    )
    this.version = version
  }
}

const compare = (a: readonly number[], b: readonly number[]): number =>
  a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!

/**
 * Throws an `UnsupportedEmberError` when `version` is not in `SUPPORTED_EMBER`. A prerelease
 * (`7.5.0-beta.1`) is not in the range, as npm semver reads the range. Build metadata (`+sha`)
 * has no effect.
 */
export function checkEmberVersion(version: string): void {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\+[0-9A-Za-z.-]+)?$/.exec(version)
  const parts = match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined
  if (!parts || compare(parts, LOWEST) < 0 || compare(parts, ABOVE) >= 0) {
    throw new UnsupportedEmberError(version)
  }
}

let supported = false

/**
 * Checks the ember-source version of the app one time. The first engine that Ember builds calls
 * it. `VERSION` is public API: https://api.emberjs.com/ember/release/modules/@ember%2Fversion
 */
export function assertSupportedEmber(): void {
  if (supported) return
  checkEmberVersion(VERSION)
  supported = true
}
