// Test helpers for an engine. It is a port of spike/no-compat/runtime/src/test-support.js of
// ember-engines pull request 924, commit 1c1ecb5:
// https://github.com/ember-engines/ember-engines/pull/924 (MIT: see LICENSE-ember-engines). A
// release of that work makes this file unnecessary.
//
// The private API, pinned to ember-source >=7.4.0 <7.7.0 by ./version.ts:
// `EngineInstance#buildChildEngineInstance()`. In ember-source 7.4.2:
// node_modules/ember-source/dist/dev/packages/@ember/engine/instance.js. The router of Ember calls
// it for each engine that it mounts. tests/private-apis.test.ts has a guard for it.
import { associateDestroyableChild } from '@ember/destroyable'
import EngineInstance from '@ember/engine/instance'
import { getContext } from '@ember/test-helpers'

/** The `hooks` of a QUnit module. */
export interface EngineHooks {
  beforeEach(hook: (this: object) => void | Promise<void>): void
}

/** The modules of an app or an engine, by their path. */
type Modules = Record<string, unknown>

/** The methods of the resolver that load a lazy engine: ember-resolver and Ember have them. */
interface ModuleResolver {
  resolve(fullName: string): unknown
  addModules(modules: Modules): void
}

/** A lazy engine in the build of Embroider: `dist/src/virtual-entrypoint.js` of `@embroider/core`. */
interface EngineBundle {
  readonly names: readonly string[]
  readonly load: () => Promise<{ default: Modules }>
}

/**
 * Builds and boots the engine `name` from the app of the test, as the router of Ember does when
 * it mounts the engine at its name. It first loads the bundle of a lazy engine. Ember destroys the
 * engine with the app of the test.
 *
 * Render a component of the engine with `render(<template>…</template>, { owner: engine })`.
 */
export async function loadEngine(name: string): Promise<EngineInstance> {
  const context = getContext()
  const owner = context && 'owner' in context ? context.owner : undefined
  if (!(owner instanceof EngineInstance)) {
    throw new Error(
      '`loadEngine` needs a test context. Call it after `setupTest`, `setupRenderingTest` or `setupApplicationTest`.',
    )
  }
  // Before each lookup of the engine: the registry of Ember remembers that a name is missing.
  await loadBundle(owner, name)
  const engine = owner.buildChildEngineInstance(name, { routable: true, mountPoint: name })
  associateDestroyableChild(owner, engine)
  await engine.boot()
  return engine
}

/** What `@embroider/router` does when a person opens the first route of a lazy engine. */
async function loadBundle(owner: EngineInstance, name: string): Promise<void> {
  const resolver = owner.lookup('resolver:current') as ModuleResolver
  if (resolver.resolve(`engine:${name}`)) return
  const { _embroiderEngineBundles_: bundles } = globalThis as {
    _embroiderEngineBundles_?: readonly EngineBundle[]
  }
  const bundle = bundles?.find(({ names }) => names.includes(name))
  if (bundle) resolver.addModules((await bundle.load()).default)
}

/**
 * Loads the engine `name` before each test, and sets it as `this.engine`. Call it after a
 * `setup*Test()` function of ember-qunit. It is the same API as `setupEngine` of
 * `ember-engines/test-support`.
 */
export function setupEngine(hooks: EngineHooks, name: string): void {
  hooks.beforeEach(async function (this: { engine?: EngineInstance }) {
    if (this.engine !== undefined) {
      throw new Error(
        'You cannot use `setupEngine` twice for the same test setup. If you need to set up multiple engines, use `loadEngine` directly.',
      )
    }
    this.engine = await loadEngine(name)
  })
}
