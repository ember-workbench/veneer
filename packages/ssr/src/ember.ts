import { createDocument } from 'simple-dom'
import Serializer from '@simple-dom/serializer'
import voidMap from '@simple-dom/void-map'
import type { SimpleDocument, SimpleNode } from '@simple-dom/interface'
import { renderComponent } from '@ember/renderer'
import { destroy } from '@ember/destroyable'
import { getOnerror, setOnerror } from '@ember/-internals/error-handling'
import type {
  FormState,
  IslandRequest,
  IslandResult,
  Render,
  RenderIsland,
  RenderRequest,
  RenderResult,
} from './contract.js'
import { badIslandName, ISLAND_NAME, islandMarkup, IslandNotFoundError } from './island.js'

/**
 * The parts of an Ember `Application` that the renderer uses. Make the app with
 * `autoboot: false`, as for a test.
 */
export interface EmberApplication {
  boot(): Promise<unknown>
  buildInstance(): EmberInstance
}

/** The parts of an `ApplicationInstance` that the renderer uses. */
export interface EmberInstance {
  register(fullName: string, value: unknown, options?: { instantiate?: boolean }): void
  lookup(fullName: string): unknown
  boot(options: object): Promise<unknown>
  visit(url: string): Promise<unknown>
  getURL(): string
  destroy(): unknown
}

/** Makes the app. A renderer calls it one time and boots the app one time. */
export type AppFactory = () => EmberApplication | Promise<EmberApplication>

export interface EmberRendererOptions {
  /** Makes the app. The renderer calls it one time and boots the app one time. */
  app: AppFactory
  /**
   * Renders with the serialization markers of Glimmer (`_renderMode: 'serialize'`), so the
   * browser can keep the server DOM: boot the app there with `visitWithRehydration()` of
   * `@veneer-ts/ember`. A private API of ember-source: Veneer supports it on 7.4.x only.
   */
  rehydrate?: boolean
}

/**
 * The request of one render, as the app reads it: `owner.lookup('veneer:request')`. The
 * `veneer` service of `@veneer-ts/ember` reads it for the app.
 */
export interface VeneerRequest {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly props: Readonly<Record<string, unknown>>
  /** The CSRF field of the host (Rails, Django, Laravel), when it has one. */
  readonly csrf?: Readonly<{ field: string; token: string }>
  /**
   * The state of the last form post that failed, from the form cookie (`__Host-veneer-form` on
   * HTTPS).
   */
  readonly form?: Readonly<FormState>
  /** The HTTP status of the page. A route sets it, for example 404. */
  status: number
}

const serializer = new Serializer(voidMap)
const html = (node: SimpleNode): string => serializer.serializeChildren(node)

const isUnrecognizedURL = (error: unknown): boolean =>
  error instanceof Error && error.name === 'UnrecognizedURLError'

/**
 * The errors that the render of a request threw. Ember renders a route in the run loop, after
 * `instance.visit()` has its result, and one run loop renders the instances of all requests. So
 * a render error does not reject `visit()`. With no `onerror`, it is an uncaught exception, and
 * the Node process stops.
 */
const renderErrors = new WeakSet<object>()

/** Marks the `onerror` handler of the renderer. */
const ROUTES_RENDER_ERRORS = Symbol('veneer.routesRenderErrors')
type Onerror = ((error: unknown) => void) & { [ROUTES_RENDER_ERRORS]?: true }

/**
 * Sets an Ember `onerror` that drops the errors in `renderErrors`: the request that threw one
 * gets it. It gives each other error to the `onerror` of the app, or throws it, as Ember does
 * with no `onerror`. An instance initializer can set an `onerror`, so this runs after each boot.
 * `setOnerror` is private: ember-source 7.4.2,
 * dist/dev/packages/@ember/-internals/error-handling/index.js. The run loop reads it in
 * dist/dev/packages/@ember/runloop/index.js (`onErrorTarget`).
 */
function routeRenderErrors(): void {
  const previous = getOnerror() as Onerror | undefined
  if (previous?.[ROUTES_RENDER_ERRORS]) return
  const onerror: Onerror = (error: unknown) => {
    if (typeof error === 'object' && error !== null && renderErrors.has(error)) return
    if (previous) return previous(error)
    throw error
  }
  onerror[ROUTES_RENDER_ERRORS] = true
  setOnerror(onerror)
}

/** The part of the private renderer state that `catchRenderErrors` changes. */
interface RendererState {
  renderRoots?: (this: unknown, ...args: unknown[]) => unknown
}

/**
 * Keeps the first error that the renderer of `instance` throws, so the request can fail with it.
 * `RendererState#renderRoots` renders each root of one renderer, and each app instance has its
 * own renderer. It is private: ember-source 7.4.2,
 * dist/dev/packages/shared-chunks/index-CIxO0NXy.js (`class RendererState`). On a version
 * without it, a render error stops the process, as before.
 */
function catchRenderErrors(instance: EmberInstance): { readonly error: unknown } {
  const caught: { error: unknown } = { error: undefined }
  const renderer = instance.lookup('renderer:-dom') as { state?: RendererState } | undefined
  const state = renderer?.state
  const renderRoots = state?.renderRoots
  if (!state || typeof renderRoots !== 'function') return caught
  state.renderRoots = function (...args: unknown[]) {
    try {
      return renderRoots.apply(this, args)
    } catch (thrown) {
      const error =
        typeof thrown === 'object' && thrown !== null
          ? thrown
          : new Error(`The render threw ${String(thrown)}`)
      renderErrors.add(error)
      caught.error ??= error
      throw error
    }
  }
  return caught
}

/**
 * Renders a stock Ember app in Node. For each request, the renderer makes an app instance with a
 * SimpleDOM document, as FastBoot did, visits the URL, and serializes the head and the body.
 */
/** Boots the app of `factory` on the first call, and gives the same app to each later call. */
function bootOnce(factory: AppFactory): () => Promise<EmberApplication> {
  let booted: Promise<EmberApplication> | undefined
  const boot = async (): Promise<EmberApplication> => {
    const app = await factory()
    await app.boot()
    return app
  }
  return () =>
    (booted ??= boot().catch((error: unknown) => {
      booted = undefined
      throw error
    }))
}

export function createEmberRenderer(options: EmberRendererOptions): Render {
  const booted = bootOnce(options.app)
  // `_renderMode` is a private boot option: ember-source 7.4.2,
  // dist/dev/packages/@ember/application/instance.js (BootOptions, lines 314-446), read by
  // `service:-dom-builder` in dist/dev/packages/shared-chunks/setup-registry-Lc-bhMmS.js.
  const renderMode = options.rehydrate ? { _renderMode: 'serialize' } : {}

  return async (request: RenderRequest): Promise<RenderResult> => {
    const app = await booted()
    const document = createDocument() as SimpleDocument
    const veneer = veneerRequest(request)
    const instance = app.buildInstance()
    try {
      instance.register('veneer:request', veneer, { instantiate: false })
      await instance.boot({
        isBrowser: false,
        document,
        rootElement: document.body,
        shouldRender: true,
        ...renderMode,
      })
      routeRenderErrors()
      const render = catchRenderErrors(instance)
      try {
        await instance.visit(request.url)
        if (render.error !== undefined) throw render.error
      } catch (error) {
        if (!isUnrecognizedURL(error)) throw error
        return notFoundResult(request)
      }
      return visitedResult({ request, veneer, document, url: instance.getURL() })
    } finally {
      instance.destroy()
    }
  }
}

/** The request that the app reads from `veneer:request`. */
function veneerRequest(request: RenderRequest): VeneerRequest {
  return {
    url: request.url,
    headers: request.headers,
    props: request.props,
    ...(request.csrf ? { csrf: request.csrf } : {}),
    ...(request.form ? { form: request.form } : {}),
    status: 200,
  }
}

/** The result for a URL that the router does not know. */
const notFoundResult = (request: RenderRequest): RenderResult => ({
  status: 404,
  head: '',
  body: '',
  headers: {},
  state: { url: request.url, props: request.props },
})

/** The result of a visit: a 302 to the URL that the app moved to, or the page. */
function visitedResult(visit: {
  request: RenderRequest
  veneer: VeneerRequest
  document: SimpleDocument
  url: string
}): RenderResult {
  const { request, veneer, document, url } = visit
  const moved = url !== request.url
  return {
    status: moved ? 302 : veneer.status,
    head: html(document.head),
    body: moved ? '' : html(document.body),
    headers: moved ? { location: url } : {},
    state: { url, props: request.props },
  }
}

export interface IslandRendererOptions {
  /** The components that a host can render, by island name, for example `{ PostCard }`. */
  islands: Record<string, object>
  /**
   * Makes the app that owns the islands. The renderer boots it one time, and makes an app
   * instance for each request, so a component can use services. Without it, each request gets
   * a new empty owner: enough for a component that uses no service.
   */
  app?: AppFactory
}

/**
 * `renderComponent` reads the global `Element` (`into instanceof Element`: ember-source 7.4.2,
 * dist/dev/packages/shared-chunks/index-CIxO0NXy.js, line 1590). Node has no `Element`, so the
 * call throws a ReferenceError. For the time of the render only, this gives Node an `Element`
 * that no value is an instance of. The render is synchronous, so no other code sees it. The
 * SimpleDOM element is new and empty, so it does not need the clear that the check guards.
 */
class NoElement {
  static [Symbol.hasInstance](): boolean {
    return false
  }
}
function withElementGlobal<T>(render: () => T): T {
  if ('Element' in globalThis) return render()
  Object.defineProperty(globalThis, 'Element', { configurable: true, value: NoElement })
  try {
    return render()
  } finally {
    Reflect.deleteProperty(globalThis, 'Element')
  }
}

/**
 * Renders islands in Node: one component for each request, with the props as its args, into a
 * SimpleDOM element. The result is the full markup of the island (`islandMarkup()`). Export it
 * as `renderIsland` next to `render`, and the sidecar serves it at `POST /island`.
 *
 * The renderer uses `renderComponent` from `@ember/renderer`
 * (https://api.emberjs.com/ember/release/functions/@ember%2Frenderer/renderComponent, RFC 1099).
 * It destroys what it renders after each request.
 */
export function createIslandRenderer(options: IslandRendererOptions): RenderIsland {
  const islands = new Map<string, object>()
  for (const [name, component] of Object.entries(options.islands)) {
    if (!ISLAND_NAME.test(name)) throw new TypeError(badIslandName(name))
    islands.set(name, component)
  }
  const booted = options.app ? bootOnce(options.app) : undefined

  return async ({ name, props }: IslandRequest): Promise<IslandResult> => {
    const component = islands.get(name)
    if (!component) throw new IslandNotFoundError(name)
    const app = await booted?.()
    const document = createDocument() as SimpleDocument
    const instance = app?.buildInstance()
    const owner: object = instance ?? {}
    try {
      // `shouldRender: false`: the instance visits no URL, and renders no outlet.
      await instance?.boot({
        isBrowser: false,
        document,
        rootElement: document.body,
        shouldRender: false,
      })
      const into = document.createElement('div')
      const result = withElementGlobal(() =>
        renderComponent(component, {
          into,
          owner,
          args: props,
          env: { document, isInteractive: false },
        }),
      )
      const body = html(into)
      result.destroy()
      return { status: 200, html: islandMarkup({ name, props, body }) }
    } finally {
      if (instance) instance.destroy()
      else destroy(owner)
    }
  }
}
