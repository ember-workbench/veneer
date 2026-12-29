// The base class of an engine, and the contract between an engine and its host. It is a port of
// spike/no-compat/runtime/src/engine.js of ember-engines pull request 924, commit 1c1ecb5:
// https://github.com/ember-engines/ember-engines/pull/924 (MIT: see LICENSE-ember-engines). A
// release of that work makes this file unnecessary.
//
// Ember builds each engine instance with `Engine#buildInstance`, a public API
// (https://api.emberjs.com/ember/release/classes/Engine/methods/buildInstance). So the contract is
// in a subclass of `EngineInstance`, and the package changes no Ember class. The subclass wires
// the engine in `boot()`, also public: Ember sets the parent before it, and looks nothing up in
// the engine before it.
//
// The private APIs, pinned to ember-source >=7.4.0 <7.7.0 by ./version.ts. In ember-source 7.4.2,
// in node_modules/ember-source/dist/dev/packages/@ember/engine/:
// - `Engine#ensureInitializers()`, in index.js (`buildInstance` of Ember calls it too).
// - The `base` option of `EngineInstance.create()`, in index.js and instance.js (`init`).
// - `getEngineParent()`, in lib/engine-parent.js. '@ember/engine' exports it, but its doc comment
//   says `@private`.
// tests/private-apis.test.ts has a guard for each one.
import EmberEngine, { getEngineParent } from '@ember/engine'
import EngineInstance, {
  type BootOptions,
  type EngineInstanceOptions,
} from '@ember/engine/instance'
import type { ExternalRoutes } from './external-routes.js'
import { EngineRouterService } from './router-service.js'
import { assertSupportedEmber } from './version.js'

/** What an engine needs from its host. */
export interface EngineDependencies {
  /** The names of the services that the engine takes from its host. */
  readonly services?: readonly string[]
  /** The names, in the engine, of the routes of the host that the engine links to. */
  readonly externalRoutes?: readonly string[]
}

/**
 * What a host gives to its engines, by the `engineName` of the engine. It is the `engines` field of the
 * app:
 *
 * ```ts
 * export default class App extends Application {
 *   engines: HostEngines = {
 *     blog: { dependencies: { services: ['session'], externalRoutes: { home: 'index' } } },
 *   }
 * }
 * ```
 */
export type HostEngines = Record<
  string,
  {
    readonly dependencies?: {
      /** The name of a service, or `{ 'name-in-the-engine': 'name-in-the-host' }`. */
      readonly services?: readonly (string | Readonly<Record<string, string>>)[]
      /** The route of the host for each external route of the engine. */
      readonly externalRoutes?: Readonly<Record<string, string>>
    }
  }
>

/** The name in the host of each service that the host gives, by its name in the engine. */
function hostNames(
  services: readonly (string | Readonly<Record<string, string>>)[] = [],
): Map<string, string> {
  return new Map(
    services.flatMap(entry =>
      typeof entry === 'string' ? [[entry, entry] as const] : Object.entries(entry),
    ),
  )
}

/**
 * An instance of `Engine`. Its checks throw an error, they do not use `assert` of Ember: a
 * production build strips each `assert`, and the engine then fails later, far from the cause.
 */
class HostedEngineInstance extends EngineInstance implements ExternalRoutes {
  declare base: Engine
  #externalRoutes = new Map<string, string>()
  #isWired = false
  #failure: { readonly error: unknown } | undefined

  override boot(options?: BootOptions) {
    // A boot that failed stays failed, as the boot promise of Ember does.
    if (this.#failure) throw this.#failure.error
    if (!this.#isWired) {
      try {
        this.#wire()
      } catch (error) {
        this.#failure = { error }
        throw error
      }
      this.#isWired = true
    }
    return super.boot(options)
  }

  /** Checks all the needs of the engine first, so a boot that fails registers nothing. */
  #wire(): void {
    const { engineName: name, dependencies: needs = {} } = this.base
    if (!name) {
      throw new Error('An engine that extends Engine of @veneer-ts/engines must set `engineName`.')
    }
    const parent = getEngineParent(this)
    if (!parent) throw new Error(`Engine '${name}' has no host. Ember sets the host of an engine.`)
    const host: EmberEngine & { engines?: HostEngines } = parent.base
    const gives = host.engines?.[name]?.dependencies ?? {}

    const names = hostNames(gives.services)
    const services = (needs.services ?? []).map(local => {
      const hostName = names.get(local)
      if (hostName === undefined) {
        throw new Error(
          `Engine '${name}' needs the service '${local}', and its host does not give it. ` +
            `Add it to \`engines.${name}.dependencies.services\` of the host.`,
        )
      }
      const service = parent.lookup(`service:${hostName}`)
      if (!service) {
        throw new Error(
          `Engine '${name}' needs the service '${local}', and its host has no service '${hostName}'.`,
        )
      }
      return [local, service] as const
    })

    const routes = (needs.externalRoutes ?? []).map(local => {
      const route = gives.externalRoutes?.[local]
      if (!route) {
        throw new Error(
          `Engine '${name}' needs the external route '${local}', and its host does not map it. ` +
            `Add it to \`engines.${name}.dependencies.externalRoutes\` of the host.`,
        )
      }
      return [local, route] as const
    })

    for (const [local, service] of services) {
      this.register(`service:${local}`, service, { instantiate: false })
    }
    this.#externalRoutes = new Map(routes)
    // The engine can have a router service of its own, or take the one of the host.
    if (!this.hasRegistration('service:router')) {
      this.register('service:router', EngineRouterService)
    }
  }

  // The name that ember-engines 0.x uses, so its `<LinkToExternal>` works in this engine too.
  _getExternalRoute(name: string): string {
    const route = this.#externalRoutes.get(name)
    if (route === undefined) {
      throw new Error(
        `Engine '${this.base.engineName}' has no external route '${name}'. Add it to \`dependencies.externalRoutes\` of the engine.`,
      )
    }
    return route
  }
}

/**
 * The base class of an engine. Extend it in the place of `Engine` of `@ember/engine`:
 *
 * ```ts
 * import { Engine } from '@veneer-ts/engines'
 *
 * export default class BlogEngine extends Engine {
 *   engineName = 'blog'
 *   modules = import.meta.glob('./{routes,templates}/**\/*.{js,ts}', { eager: true })
 *   dependencies = { services: ['session'], externalRoutes: ['home'] }
 * }
 * ```
 *
 * When the engine boots, it gets the services of its host, the external routes, and a `router`
 * service (`EngineRouterService`). When the host does not give a dependency, the boot stops with
 * an error that names it. An engine with no `dependencies` needs no entry in the host.
 */
export class Engine extends EmberEngine {
  /**
   * The name of the engine in the `engines` map of the host. `this.mount()` of the host takes the
   * name of the package of the engine, which can be different.
   */
  declare engineName: string
  /** The services and the routes that the engine needs from its host. */
  declare dependencies?: EngineDependencies

  override buildInstance(options: EngineInstanceOptions = {}): EngineInstance {
    assertSupportedEmber()
    this.ensureInitializers()
    return HostedEngineInstance.create({ ...options, base: this })
  }
}
