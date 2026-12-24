import Service from '@ember/service'
import { getOwner } from '@ember/owner'
import type Owner from '@ember/owner'
import { trackedObject } from '@ember/reactive/collections'
import type RouterService from '@ember/routing/router-service'
import { setPageRefresher } from '../refresh.js'
import {
  PROPS_MEDIA_TYPE,
  readState,
  setPageState,
  type FormState,
  type VeneerState,
} from '../state.js'

export {
  type FormState,
  PROPS_MEDIA_TYPE,
  readState,
  STATE_ID,
  type StateSource,
  type VeneerState,
} from '../state.js'

/**
 * The request that `@veneer-ts/ssr/ember` registers at `veneer:request` for each server render.
 * The renderer reads `status` after the render.
 */
export interface VeneerRequest {
  url: string
  headers: Record<string, string>
  props: Record<string, unknown>
  /** The CSRF field of the host (Rails, Django, Laravel), when it has one. */
  csrf?: { field: string; token: string }
  /**
   * The state of the last form post that failed, from the form cookie (`__Host-veneer-form` on
   * HTTPS).
   */
  form?: FormState
  status: number
}

/** True after a redirect, or for an answer of a different origin. */
function isOtherPage(response: Response, location: Location): boolean {
  if (response.redirected) return true
  // `response.url` is empty for a `Response` that the page makes, not for an answer of fetch.
  return response.url !== '' && new URL(response.url).origin !== location.origin
}

/** The state in a props-only answer. It throws for a 5xx status and for a body with no state. */
async function stateOf(response: Response, url: string): Promise<VeneerState> {
  // A 4xx answer with a valid state is a page too, for example a 404 after a function deleted
  // the record of the page. `readState` refuses a 4xx answer that is not a state.
  if (response.status >= 500)
    throw new Error(`veneer: the props answer of ${url} has the status ${response.status}`)
  // The body has the bytes of the text of the state script, so `readState` reads it.
  const text = await response.text()
  const state = readState({ getElementById: () => ({ textContent: text }) })
  if (!state) throw new Error(`veneer: the props answer of ${url} is not a state`)
  return state
}

/**
 * The props that the host loaded for the page, on the server and in the browser.
 *
 * - On the server, the service reads the request of the render (`veneer:request`).
 * - In the browser, it reads the state script that the host put in the page.
 * - With no Veneer host, `props` is `{}` and `take()` gives undefined: the routes fetch, as in
 *   a stock Ember app.
 * - `props` is tracked: `refresh()` replaces it, and a template that reads it updates.
 *
 * ```ts
 * export default class PostRoute extends Route {
 *   @service declare veneer: VeneerService
 *   model({ id }: { id: string }) {
 *     return this.veneer.take<Post>('post') ?? this.store.findRecord('post', id)
 *   }
 * }
 * ```
 */
export default class VeneerService extends Service {
  #request: VeneerRequest | undefined
  // A `trackedObject` of '@ember/reactive/collections' (RFC 1068), as in `serverAction`. It is
  // in each version of the peer range (see server-action.ts).
  #page = trackedObject<{ state: VeneerState | undefined }>({ state: undefined })
  #taken = new Set<string>()
  #refreshes = 0
  #unregister: (() => void) | undefined

  constructor(owner: Owner) {
    super(owner)
    const request = owner.lookup('veneer:request')
    if (request) this.#request = request as VeneerRequest
    else if (typeof document !== 'undefined') {
      this.#page.state = readState(document)
      setPageState(this.#page.state)
      // Only in the browser: a server function that asks for a refresh runs `refresh()`.
      this.#unregister = setPageRefresher(() => this.refresh())
    }
  }

  override willDestroy(): void {
    this.#unregister?.()
    super.willDestroy()
  }

  /** True in a server render. */
  get isServer(): boolean {
    return this.#request !== undefined
  }

  /** All the props of the page. `{}` without a Veneer host. */
  get props(): Record<string, unknown> {
    return this.#request?.props ?? this.#page.state?.props ?? {}
  }

  /**
   * The URL of the page (the path and the query): the URL of the request on the server, the URL
   * of the state in the browser. `undefined` without a Veneer host.
   */
  get url(): string | undefined {
    return this.#request?.url ?? this.#page.state?.url
  }

  /**
   * The CSRF field of the host, for the hidden field of a form: from the render request on the
   * server, from `csrfField` and `csrf` of the state in the browser. `undefined` on a host with
   * no CSRF (the Node hosts).
   */
  get csrf(): { field: string; token: string } | undefined {
    if (this.#request) return this.#request.csrf
    const state = this.#page.state
    return state?.csrf !== undefined && state.csrfField !== undefined
      ? { field: state.csrfField, token: state.csrf }
      : undefined
  }

  /**
   * The state of the last form post that failed, after a post with no JavaScript: from the
   * render request on the server, from the state in the browser. A refresh clears it.
   */
  get form(): FormState | undefined {
    return this.#request ? this.#request.form : this.#page.state?.form
  }

  /** The request headers of a server render (names in lower case). `{}` in the browser. */
  get headers(): Record<string, string> {
    return this.#request?.headers ?? {}
  }

  /**
   * The prop `key`, one time only. The first visit to a route uses the props of the host. Each
   * later call gives undefined, so a later visit fetches fresh data.
   */
  take<T = unknown>(key: string): T | undefined {
    if (this.#taken.has(key)) return undefined
    this.#taken.add(key)
    return this.props[key] as T | undefined
  }

  /**
   * Loads the props of the page again from the host, in the browser. A server function that
   * asks for a refresh calls it. It sends `GET` for the URL of the page with
   * `Accept: application/vnd.veneer.props+json`, and reads the answer with the checks of
   * `readState`. Then it replaces the props and the CSRF token, clears the taken props, and
   * refreshes the routes, so each model hook runs again and `take()` gives the new props.
   *
   * It rejects when the answer has a 5xx status or is not a state: the page then
   * keeps its props. When two refreshes run at the same time, the last one that started wins.
   *
   * The request goes to the full URL of the page, with no hash, in the `same-origin` mode: a
   * relative path that starts with `//` would go to a different host. After a redirect, or for
   * an answer of a different origin, the answer is the state of a different page: the browser
   * then loads the page again (`location.reload()`).
   */
  async refresh(): Promise<void> {
    if (this.#request) throw new Error('veneer: refresh() runs in the browser only')
    const id = ++this.#refreshes
    const { location } = globalThis
    const target = new URL(location.href)
    target.hash = ''
    const response = await globalThis.fetch(target, {
      headers: { Accept: PROPS_MEDIA_TYPE },
      credentials: 'same-origin',
      mode: 'same-origin',
    })
    if (isOtherPage(response, location)) {
      location.reload()
      return
    }
    const state = await stateOf(response, `${target.pathname}${target.search}`)
    // A later refresh started, or the app is destroyed: this answer has no use.
    if (id !== this.#refreshes || this.isDestroying) return
    this.#page.state = state
    setPageState(state)
    this.#taken.clear()
    // `RouterService#refresh()` with no route name refreshes each active route: the model hooks
    // run again. It is public since Ember 4.1, and the same in each version of the peer range:
    // ember-source 6.8.0 (dist/packages/@ember/routing/router-service.js, line 501) and 7.4.2
    // (dist/dev/packages/@ember/routing/router-service.js, line 565). API docs:
    // https://api.emberjs.com/ember/release/classes/RouterService/methods/refresh?anchor=refresh
    const router = getOwner(this)!.lookup('service:router') as RouterService
    await router.refresh()
  }

  /** Sets the status of a server render, such as 404. No effect in the browser. */
  setStatus(status: number): void {
    if (this.#request) this.#request.status = status
  }
}
