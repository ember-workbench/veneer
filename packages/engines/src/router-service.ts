// The `router` service of an engine. It is a port of spike/no-compat/runtime/src/services/router.js
// of ember-engines pull request 924, commit 1c1ecb5:
// https://github.com/ember-engines/ember-engines/pull/924 (MIT: see LICENSE-ember-engines). A
// release of that work makes this file unnecessary.
//
// It calls the public `RouterService` of the host
// (https://api.emberjs.com/ember/release/classes/RouterService).
//
// The private API, pinned to ember-source >=7.4.0 <7.7.0 by ./version.ts: the `mountPoint` of an
// engine instance. In ember-source 7.4.2: `_getEngineInstance` in node_modules/ember-source/dist/
// dev/packages/@ember/routing/router.js sets it. tests/private-apis.test.ts has a guard for it.
import { assert } from '@ember/debug'
import { isDestroying, registerDestructor } from '@ember/destroyable'
import { dependentKeyCompat } from '@ember/object/compat'
import type Owner from '@ember/owner'
import type Route from '@ember/routing/route'
import type RouterService from '@ember/routing/router-service'
import Service from '@ember/service'
import { externalRoute } from './external-routes.js'
import { mountPointOf, rootOwner } from './root-owner.js'

/** A route event of `RouterService`. */
export type RouteEvent = 'routeWillChange' | 'routeDidChange'

type Transition = ReturnType<RouterService['transitionTo']>
/** The arguments of `transitionTo` after the name of the route: models, then `{ queryParams }`. */
type RouteModels = unknown[]
type Callback = (transition: Transition) => void
type Method = Callback | string

interface Listener {
  readonly target: object | null
  readonly method: Method
  readonly once: boolean
}

/** As in `RouterService` of Ember: an empty string, or one that starts with `/`, is a URL. */
const isUrl = (name: string): boolean => name === '' || name.startsWith('/')

/** The two forms of `on`, `one` and `off`: `(event, method)` and `(event, target, method)`. */
const listenerOf = (
  targetOrMethod: object | Method,
  method: Method | undefined,
  once = false,
): Listener =>
  method === undefined
    ? { target: null, method: targetOrMethod as Method, once }
    : { target: targetOrMethod as object, method, once }

/**
 * The `router` service of an engine. Its routes have their names in the engine: `'post'` is the
 * route `blog.post` of the host. A method with the name `…External` takes an external route of the
 * engine, and goes to the route that the host gives for it.
 *
 * The base class `Engine` registers it, so an engine injects it as an app does:
 *
 * ```ts
 * @service declare router: EngineRouterService
 *
 * leave = () => this.router.transitionToExternal('home')
 * ```
 *
 * The route events are the events of the host. The listeners are on this service, so they stop
 * when Ember destroys the engine.
 */
export class EngineRouterService extends Service {
  readonly #engine: Owner
  readonly #host: RouterService
  readonly #listeners = new Map<string, readonly Listener[]>()

  static {
    // `@dependentKeyCompat` (public API), so a classic computed property can depend on these
    // getters. It is a legacy decorator, and TypeScript compiles the decorators of TC39, so this
    // calls it as a function.
    const prototype = this.prototype
    for (const key of ['rootURL', 'currentURL', 'currentRouteName'] as const) {
      const getter = Object.getOwnPropertyDescriptor(prototype, key)
      if (getter) Object.defineProperty(prototype, key, dependentKeyCompat(prototype, key, getter))
    }
  }

  constructor(owner: Owner) {
    super(owner)
    this.#engine = owner
    const host = rootOwner(owner).lookup('service:router') as RouterService
    this.#host = host
    const willChange: Callback = transition => this.#send('routeWillChange', transition)
    const didChange: Callback = transition => this.#send('routeDidChange', transition)
    host.on('routeWillChange', willChange)
    host.on('routeDidChange', didChange)
    registerDestructor(this, () => {
      // The host can be in the middle of an event: it then still calls `#send`.
      this.#listeners.clear()
      // When Ember destroys the whole app, the router service of the host goes too.
      if (isDestroying(host)) return
      host.off('routeWillChange', willChange)
      host.off('routeDidChange', didChange)
    })
  }

  /** The router service of the host. */
  get externalRouter(): RouterService {
    return this.#host
  }

  get rootURL(): string {
    return this.#host.rootURL
  }

  /** The URL of the page, with the part of the host. */
  get currentURL(): string | null {
    return this.#host.currentURL
  }

  /**
   * The current route, by its name in the engine. It is `null` when no route of the engine is
   * current: before the first transition, on a route of the host, and in an engine of `{{mount}}`.
   */
  get currentRouteName(): string | null {
    const name = this.#host.currentRouteName
    const mountPoint = mountPointOf(this.#engine)
    if (!name || !mountPoint) return null
    if (name === mountPoint) return 'application'
    return name.startsWith(`${mountPoint}.`) ? name.slice(mountPoint.length + 1) : null
  }

  /** Goes to a route of the engine, or to a URL of the app. */
  transitionTo(...args: RouteModels): Transition {
    return this.#host.transitionTo(...this.#inHost(args))
  }

  /** As `transitionTo`, with no new entry in the history of the browser. */
  replaceWith(...args: RouteModels): Transition {
    return this.#host.replaceWith(...this.#inHost(args))
  }

  /** The URL of a route of the engine. */
  urlFor(name: string, ...models: RouteModels): string {
    return this.#host.urlFor(this.#routeName(name), ...models)
  }

  /** True when a route of the engine is active. */
  isActive(name: string, ...models: RouteModels): boolean {
    return this.#host.isActive(this.#routeName(name), ...models)
  }

  /**
   * Runs the model hooks of an active route of the engine again, and those of its child routes.
   * With no name, it refreshes each active route of the engine.
   */
  refresh(name?: string): Transition {
    // As in `RouterService` of Ember, an empty name is no name.
    name ||= 'application'
    // `refresh` of the host looks the route up in the host, and the host has no route of the
    // engine. So the route refreshes itself.
    const route = this.#engine.lookup(`route:${name}`) as Route | undefined
    assert(`The route "${name}" was not found`, route)
    assert(`The route "${name}" is currently not active`, this.isActive(name))
    return route.refresh()
  }

  /** Goes to the route that the host gives for the external route `name`. */
  transitionToExternal(name: string, ...models: RouteModels): Transition {
    return this.#host.transitionTo(externalRoute(this.#engine, name), ...models)
  }

  /** As `transitionToExternal`, with no new entry in the history of the browser. */
  replaceWithExternal(name: string, ...models: RouteModels): Transition {
    return this.#host.replaceWith(externalRoute(this.#engine, name), ...models)
  }

  /** The URL of an external route. */
  urlForExternal(name: string, ...models: RouteModels): string {
    return this.#host.urlFor(externalRoute(this.#engine, name), ...models)
  }

  /** True when an external route is active. */
  isActiveExternal(name: string, ...models: RouteModels): boolean {
    return this.#host.isActive(externalRoute(this.#engine, name), ...models)
  }

  /** Runs the model hooks of an active external route again. */
  refreshExternal(name: string): Transition {
    return this.#host.refresh(externalRoute(this.#engine, name))
  }

  /** Calls `method` at each route event of the host. A second call with it changes nothing. */
  on(event: RouteEvent, method: Method): this
  on(event: RouteEvent, target: object, method: Method): this
  on(event: RouteEvent, targetOrMethod: object | Method, method?: Method): this {
    return this.#add(event, listenerOf(targetOrMethod, method))
  }

  /** As `on`, for one event only. */
  one(event: RouteEvent, method: Method): this
  one(event: RouteEvent, target: object, method: Method): this
  one(event: RouteEvent, targetOrMethod: object | Method, method?: Method): this {
    return this.#add(event, listenerOf(targetOrMethod, method, true))
  }

  /** Stops a listener of `on` or `one`. Give the same arguments. */
  off(event: RouteEvent, method: Method): this
  off(event: RouteEvent, target: object, method: Method): this
  off(event: RouteEvent, targetOrMethod: object | Method, method?: Method): this {
    return this.#remove(event, listenerOf(targetOrMethod, method))
  }

  /** True when the engine has a listener for `event`. */
  has(event: RouteEvent): boolean {
    return (this.#listeners.get(event)?.length ?? 0) > 0
  }

  #routeName(name: string): string {
    const mountPoint = mountPointOf(this.#engine)
    if (!mountPoint) {
      throw new Error(
        `The engine has no mount point, so it has no route "${name}". Use the *External methods for the routes of the host.`,
      )
    }
    return name === 'application' ? mountPoint : `${mountPoint}.${name}`
  }

  /**
   * The arguments for the host. A string first is a URL or the name of a route. With no string,
   * the models and the query params are for the current route, as in `RouterService` of Ember.
   */
  #inHost(args: RouteModels): Parameters<RouterService['transitionTo']> {
    const [name, ...models] = args
    if (typeof name !== 'string') return args as Parameters<RouterService['transitionTo']>
    return isUrl(name) ? [name] : [this.#routeName(name), ...models]
  }

  #add(event: string, listener: Listener): this {
    const { method } = listener
    assert(
      `A listener for '${event}' needs a function or the name of a method.`,
      typeof method === 'function' || typeof method === 'string',
    )
    this.#remove(event, listener)
    this.#listeners.set(event, [...(this.#listeners.get(event) ?? []), listener])
    return this
  }

  #remove(event: string, { target, method }: Listener): this {
    const listeners = this.#listeners.get(event) ?? []
    this.#listeners.set(
      event,
      listeners.filter(listener => listener.target !== target || listener.method !== method),
    )
    return this
  }

  /** `this` of a listener is its target. With no target, it is this service. */
  #send(event: string, transition: Transition): void {
    for (const listener of this.#listeners.get(event) ?? []) {
      if (listener.once) this.#remove(event, listener)
      const target = listener.target ?? this
      const method: unknown =
        typeof listener.method === 'string' ? Reflect.get(target, listener.method) : listener.method
      if (typeof method !== 'function') {
        throw new Error(`The listener for '${event}' has no method '${String(listener.method)}'.`)
      }
      method.call(target, transition)
    }
  }
}
