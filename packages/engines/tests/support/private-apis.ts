// A guard for each private API of Ember that the runtime uses. A guard throws an error that names
// the API, the ember-source version, and the file that uses it, when the API is absent or
// different. `private-apis.test.ts` runs each guard on the ember-source of the repo, and on an
// Ember with the API absent and different.
//
// The guards take the Ember modules as an argument, so a test can give them a changed one.
import type EmberEngine from '@ember/engine'
import type { getEngineParent, setEngineParent } from '@ember/engine'
import type EngineInstance from '@ember/engine/instance'
import { VERSION } from '@ember/version'

export interface EmberModules {
  readonly Engine: typeof EmberEngine
  readonly EngineInstance: typeof EngineInstance
  readonly getEngineParent: typeof getEngineParent
  readonly setEngineParent: typeof setEngineParent
}

/** The error of a guard. */
export class PrivateApiError extends Error {
  override name = 'PrivateApiError'
  constructor(api: string, problem: string, user: string) {
    super(
      `The private API ${api} of ember-source ${VERSION} is not the one that @veneer-ts/engines ` +
        `uses: ${problem}. ${user} uses it. Read the source of this ember-source version, correct ` +
        'that file, and then change SUPPORTED_EMBER in packages/engines/src/version.ts.',
    )
  }
}

/** What `read` gives, or the text of the error that it throws. */
const attempt = <T>(read: () => T): { value: T } | { problem: string } => {
  try {
    return { value: read() }
  } catch (error) {
    return { problem: `it throws "${error instanceof Error ? error.message : String(error)}"` }
  }
}

/** Checks one use of an API: `expected` says what must be true, `holds` gives it. */
function check(api: string, user: string, expected: string, holds: () => boolean): void {
  const result = attempt(holds)
  if ('problem' in result) throw new PrivateApiError(api, result.problem, user)
  if (!result.value) throw new PrivateApiError(api, `it is not true that ${expected}`, user)
}

/** An engine class with no modules, with a name for its registry. */
const emptyEngine = (Engine: typeof EmberEngine): typeof EmberEngine =>
  class extends Engine {
    override modules = {}
  }

/** `Engine#ensureInitializers()` runs the initializers of an engine, one time. */
export function guardEnsureInitializers({ Engine }: EmberModules): void {
  const api = 'Engine#ensureInitializers()'
  const user = 'Engine#buildInstance in packages/engines/src/engine.ts'
  let runs = 0
  const Guarded = emptyEngine(Engine)
  Guarded.initializer({ name: 'guard', initialize: () => void runs++ })
  const engine = Guarded.create() as EmberEngine
  check(api, user, 'the method is there', () => typeof engine.ensureInitializers === 'function')
  check(api, user, 'the first call runs the initializers', () => {
    engine.ensureInitializers()
    return runs === 1
  })
  check(api, user, 'the second call does not run them again', () => {
    engine.ensureInitializers()
    return runs === 1
  })
}

/** `EngineInstance.create({ base })` makes an instance of the engine `base`. */
export function guardBaseOption({ Engine, EngineInstance }: EmberModules): void {
  const api = 'the `base` option of EngineInstance.create()'
  const user = 'Engine#buildInstance in packages/engines/src/engine.ts'
  const engine = emptyEngine(Engine).create() as EmberEngine
  engine.register('service:guard', { isGuard: true }, { instantiate: false })
  check(api, user, 'the `base` of the instance is the engine', () => {
    const instance = EngineInstance.create({ base: engine }) as EngineInstance
    return instance.base === engine
  })
  check(api, user, 'the instance finds what the engine registers', () => {
    const instance = EngineInstance.create({ base: engine }) as EngineInstance
    return instance.lookup('service:guard') === engine.resolveRegistration('service:guard')
  })
}

/** The instances that a router mounts, by the name of their engine. */
export type Mounted = readonly { readonly name: string; readonly instance: object }[]

/**
 * The `mountPoint` of an engine instance is the full name of the route that mounts it.
 * `mounted` has the instances that the router of Ember made for the route map
 * `mount('one'); mount('one', { as: 'two' }); route('deep', () => mount('one'))`.
 */
export function guardMountPoint(mounted: Mounted): void {
  const api = 'EngineInstance#mountPoint'
  const user = 'mountPointOf in packages/engines/src/root-owner.ts'
  check(api, user, 'the instances have the mount points "one", "two" and "deep.one"', () => {
    const points = mounted.map(({ instance }) => Reflect.get(instance, 'mountPoint') as unknown)
    return JSON.stringify(points) === JSON.stringify(['one', 'two', 'deep.one'])
  })
}

/**
 * `buildChildEngineInstance(name, { routable, mountPoint })` builds the engine `name`, with the
 * options and with this instance as its parent. It does not boot it.
 */
export function guardBuildChildEngineInstance(
  { Engine, EngineInstance, getEngineParent }: EmberModules,
  parent: EngineInstance,
): void {
  const api = 'EngineInstance#buildChildEngineInstance()'
  const user = 'loadEngine in packages/engines/src/test-support.ts'
  check(
    api,
    user,
    'the method is there',
    () => typeof parent.buildChildEngineInstance === 'function',
  )
  parent.register('engine:guard-child', emptyEngine(Engine))
  const build = () =>
    parent.buildChildEngineInstance('guard-child', { routable: true, mountPoint: 'guard' })
  check(api, user, 'it gives an EngineInstance', () => build() instanceof EngineInstance)
  check(api, user, 'the instance has the options', () => {
    const { routable, mountPoint } = build()
    return routable === true && mountPoint === 'guard'
  })
  check(api, user, 'the parent of the instance is the caller', () => {
    return getEngineParent(build()) === parent
  })
  check(api, user, 'the instance is not booted', () => build()._booted === false)
}

/** `getEngineParent(instance)` gives the parent that Ember sets, and `undefined` for an app. */
export function guardGetEngineParent(
  { Engine, EngineInstance, getEngineParent, setEngineParent }: EmberModules,
  parent: EngineInstance,
): void {
  const api = 'getEngineParent()'
  const user = 'packages/engines/src/engine.ts and packages/engines/src/root-owner.ts'
  check(api, user, 'the function is there', () => typeof getEngineParent === 'function')
  check(api, user, 'it gives the parent of an engine', () => {
    const base = emptyEngine(Engine).create() as EmberEngine
    const child = EngineInstance.create({ base }) as EngineInstance
    setEngineParent(child, parent)
    return getEngineParent(child) === parent
  })
  check(api, user, 'an app has no parent', () => getEngineParent(parent) === undefined)
}
