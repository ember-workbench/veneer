// `withArgs` gives the keys of an object to a component as its named args. Stock Ember cannot
// do this: `(component)` takes each named arg by name, in the template.
//
// The public APIs: `setHelperManager` and `capabilities` of '@ember/helper'
// (https://api.emberjs.com/ember/release/functions/@ember%2Fhelper/setHelperManager).
//
// The private APIs, pinned to ember-source >=7.4.0 <7.7.0 by ./version.ts:
// - `curry`, `createCapturedArgs` and `EMPTY_POSITIONAL` of '@glimmer/runtime'. In ember-source
//   7.4.2: node_modules/ember-source/dist/dev/packages/@glimmer/runtime/index.js, from
//   shared-chunks/arguments-LEaMCStR.js. Types: types/stable/@glimmer/runtime/lib/curried-value.d.ts
//   and lib/vm/arguments.d.ts.
// - `createComputeRef` of '@glimmer/reference': node_modules/ember-source/dist/dev/packages/
//   @glimmer/reference/index.js. Types: types/stable/@glimmer/reference/lib/reference.d.ts.
//
// Ember's own `{{mount}}` helper makes a curried component in the same way: `curry(0, definition,
// owner, createCapturedArgs(named, EMPTY_POSITIONAL))` in a compute ref that keeps the last value
// (`mountHelper` in node_modules/ember-source/dist/dev/packages/shared-chunks/
// setup-registry-Lc-bhMmS.js). `0` is the curried type of a component (`CurriedComponent = 0` in
// types/stable/@glimmer/interfaces/lib/curry.d.ts).
import { capabilities, setHelperManager } from '@ember/helper'
import { createCapturedArgs, curry, EMPTY_POSITIONAL, type CurriedValue } from '@glimmer/runtime'
import { createComputeRef, type Reference } from '@glimmer/reference'
import type { Arguments, CurriedComponent, Owner } from '@glimmer/interfaces'
import { assertSupportedEmber } from './version.js'

/** The `withArgs` helper. Use it in a template: `(withArgs Component args)`. */
export interface WithArgs {
  readonly name: 'withArgs'
}

/** The state of one `(withArgs)` in a template. */
interface Bucket {
  readonly args: Arguments
  /** The last component, the last keys and the curried component of them. */
  component: object | undefined
  keys: ReadonlySet<string>
  value: CurriedValue<CurriedComponent> | null
}

const usage = 'Use it as (withArgs Component args), with an object of named args.'

function fail(message: string): never {
  throw new Error(`withArgs: ${message} ${usage}`)
}

const sameKeys = (keys: readonly string[], last: ReadonlySet<string>): boolean =>
  keys.length === last.size && keys.every(key => last.has(key))

const isNil = (value: unknown): value is null | undefined => value === null || value === undefined

/** Checks the args of one call and gives the component and the object. */
function readArgs(args: Arguments): { component: unknown; object: unknown } {
  const { positional, named } = args
  if (Object.keys(named).length > 0) fail('it takes no named arguments.')
  if (positional.length !== 2) fail('it takes two positional arguments.')
  const component = positional[0]
  const object = positional[1]
  if (isNil(component)) return { component, object }
  checkComponent(component)
  if (!isNil(object) && typeof object !== 'object') {
    fail(`the args must be an object, not ${typeof object}.`)
  }
  return { component, object }
}

function checkComponent(component: unknown): void {
  if (typeof component === 'string') {
    fail(
      `the component must be a component definition, not a string ("${component}"). Use (component "${component}") to look a component up by name.`,
    )
  }
  if (typeof component !== 'object' && typeof component !== 'function') {
    fail(`the component must be a component definition, not ${typeof component}.`)
  }
}

/** One compute ref for each key. The ref reads the current object, so a new value shows at once. */
function keyRefs(bucket: Bucket, keys: readonly string[]): Record<string, Reference> {
  const refs: Record<string, Reference> = {}
  for (const key of keys) {
    refs[key] = createComputeRef(() => {
      const current = bucket.args.positional[1]
      return typeof current === 'object' && current !== null ? Reflect.get(current, key) : undefined
    }, null)
  }
  return refs
}

class WithArgsManager {
  readonly capabilities = capabilities('3.23', { hasValue: true })
  private readonly owner: Owner

  constructor(owner: Owner) {
    this.owner = owner
  }

  createHelper(_definition: object, args: Arguments): Bucket {
    return { args, component: undefined, keys: new Set(), value: null }
  }

  /**
   * Gives a curried component with a named arg for each key of the object. Glimmer calls this in
   * a tracking frame. It reads the two positional args and the keys of the object, not the
   * values. Thus a new value does not make a new curried component: the compute ref of the key
   * reads the value, and only the child renders again. A new component or a different set of keys
   * makes a new curried component, and Glimmer makes a new instance of the child.
   */
  getValue(bucket: Bucket): CurriedValue<CurriedComponent> | null {
    const { component, object } = readArgs(bucket.args)
    if (isNil(component)) {
      bucket.component = undefined
      bucket.value = null
      return null
    }
    const keys = object ? Object.keys(object) : []
    if (bucket.value && component === bucket.component && sameKeys(keys, bucket.keys)) {
      return bucket.value
    }
    return this.curryKeys(bucket, component, keys)
  }

  /** Makes a new curried component and keeps it in the bucket. */
  private curryKeys(
    bucket: Bucket,
    component: object,
    keys: readonly string[],
  ): CurriedValue<CurriedComponent> {
    // The named args of the curried component. At the invocation, Glimmer keeps the args of the
    // invocation and adds only the other names: `args.named.merge(...)` in VM_PREPARE_ARGS_OP and
    // `NamedArgumentsImpl.merge` in node_modules/ember-source/dist/dev/packages/shared-chunks/
    // arguments-LEaMCStR.js. Thus an arg of the invocation wins.
    const refs = keyRefs(bucket, keys)
    const value = curry(0, component, this.owner, createCapturedArgs(refs, EMPTY_POSITIONAL))
    bucket.component = component
    bucket.keys = new Set(keys)
    bucket.value = value
    return value
  }

  getDebugName(): string {
    return 'withArgs'
  }
}

/**
 * Gives a curried component: `Component` with a named arg for each key of `args`.
 *
 * ```hbs
 * {{#let (withArgs Child @options) as |C|}}<C @extra="x" />{{/let}}
 * <Layout @body={{withArgs Child this.args}} />
 * ```
 *
 * - The named args are the own enumerable keys of the object (`Object.keys`).
 * - An arg of the invocation wins over a key of the object.
 * - With `(component)`, the last curry wins: `(withArgs (component Child a=1) args)` gives
 *   `args.a`, and `(component (withArgs Child args) a=1)` gives `1`.
 * - A change to a tracked value in the object renders the child again, with the same instance.
 *   A new set of keys, or a different component, makes a new instance.
 * - A `null` or `undefined` component gives `null`, as `(component)` does. A `null` or
 *   `undefined` object gives no named args.
 */
export const withArgs: WithArgs = setHelperManager(
  (owner: Owner | undefined) => {
    assertSupportedEmber()
    if (owner === undefined) {
      throw new Error('withArgs: the helper has no owner. Use it in a template of an Ember app.')
    }
    return new WithArgsManager(owner)
  },
  { name: 'withArgs' } as const,
)
