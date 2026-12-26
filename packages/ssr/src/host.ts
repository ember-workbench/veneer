import type { FormState, Render, RenderIsland, RenderRequest, RenderResult } from './contract.js'
import { isRendererUnavailable, UnsafeRedirectError } from './errors.js'
import {
  FORM_COOKIE_DELETE,
  FORM_COOKIE_DELETE_SECURE,
  formCookieName,
  readFormCookie,
} from './functions.js'
import { DEFAULT_FORWARD_HEADERS, forwardedHeaders, type HeaderSource } from './headers.js'
import { badIslandName, ISLAND_NAME, islandMarkup, isPlainObject } from './island.js'
import { fallbackPageHtml, pageHtml, type PageHtmlOptions } from './page.js'
import { propsAnswer, wantsProps } from './state.js'

/** Gets the warning of a fallback. `console`, a pino logger and the Nest `Logger` have `warn`. */
export interface VeneerLogger {
  warn(message: string): void
  /** Gets the error of a server function that throws. Without it, `warn` gets the stack. */
  error?(message: string, error?: unknown): void
}

/** The options of a Node host adapter. The adapters of Express, Fastify, Hono, NestJS and Next.js take them. */
export interface VeneerHostOptions extends PageHtmlOptions {
  /**
   * Renders a page: `createEmberRenderer({ app })` of `@veneer-ts/ssr/ember` in the same
   * process, or `createSidecarClient({ url }).render` for a sidecar in its own process.
   */
  render: Render
  /**
   * Renders an island: `createIslandRenderer({ islands })`, or
   * `createSidecarClient({ url }).renderIsland`. Without it, an island throws.
   */
  renderIsland?: RenderIsland
  /**
   * When the renderer throws a `RendererUnavailableError`, send the page for the browser only
   * (and an island with an empty body), and log a warning. The default is `true`. When `false`,
   * the error goes to the error path of the framework.
   */
  fallback?: boolean
  /** The request headers that go to the renderer. The default is `['accept-language']`. */
  forwardHeaders?: readonly string[]
  /** Gets the warning of a fallback. The default is `console`. */
  logger?: VeneerLogger
}

/** One page to render. */
export interface PageRequest {
  /** The path and the query of the request, for example `/posts/1?tab=comments`. */
  url: string
  /** The headers of the request. Only the headers of `forwardHeaders` go to the renderer. */
  headers: HeaderSource
  /** The data of the page: a JSON object. The default is `{}`. */
  props?: Record<string, unknown>
  /** The status of the page. It replaces the status of the result, but not of a redirect. */
  status?: number
  /** The logger of this request, for example `request.log` of Fastify. */
  logger?: VeneerLogger
  /**
   * True for an HTTPS request. The page then reads and deletes the `__Host-veneer-form` cookie,
   * the cookie that `createFunctionHandler` sets on HTTPS. The default is false.
   */
  secure?: boolean
}

/** One island to render. */
export interface IslandCall {
  /** The name of the island, for example `PostCard`. It must match `ISLAND_NAME`. */
  name: string
  /** The args of the component: a JSON object. The default is `{}`. */
  props?: Record<string, unknown>
  /** The headers of the request. Only the headers of `forwardHeaders` go to the renderer. */
  headers: HeaderSource
  /** The logger of this request. */
  logger?: VeneerLogger
}

/** The answer of a page: an HTML document, the props-only answer, or a redirect. */
export type PageAnswer =
  | {
      redirect: false
      status: number
      /**
       * The headers of the result, `content-type: text/html; charset=utf-8` and `vary: Accept`.
       * For the props-only answer, the headers of `propsAnswer()`.
       */
      headers: Record<string, string>
      /** The full HTML document, or the JSON of the props-only answer. Send it as it is. */
      html: string
    }
  | {
      redirect: true
      /** The status of the redirect, for example 302. */
      status: number
      /** The headers of the result, with no `location`. */
      headers: Record<string, string>
      /** The location of the redirect: a path on this site. */
      location: string
    }

/** The part of a Node host adapter that does not know the framework. */
export interface VeneerHost {
  /** Renders a page, with the fallback. */
  page(request: PageRequest): Promise<PageAnswer>
  /** Renders an island and gives its markup (`islandMarkup()`), with the fallback. */
  island(call: IslandCall): Promise<string>
}

const HTML = 'text/html; charset=utf-8'

/**
 * A path on this site: it starts with one `/`, and it has no backslash, no space and no
 * control character. A browser reads `//host` and `/\host` as a URL of a different host. This is
 * the check of the Django adapter (`_is_path`).
 */
const isSitePath = (url: string): boolean =>
  url.startsWith('/') &&
  !url.startsWith('//') &&
  !url.includes('\\') &&
  ![...url].some(char => char <= ' ' || char === '\u007f')

/**
 * The JSON form of the props: the renderer gets the same props as the browser, which reads them
 * from the state script. For example, a `Date` becomes its ISO string.
 */
function jsonProps(props: Record<string, unknown> = {}): Record<string, unknown> {
  const value: unknown = JSON.parse(JSON.stringify(props) ?? 'null')
  if (!isPlainObject(value)) throw new TypeError('veneer: props must be a JSON object')
  return value
}

/** The headers that the host writes itself: the redirect, and the headers of the body. */
const OWN_HEADERS = new Set(['location', 'content-length', 'content-type'])

/** The headers of a result for the response, with no header of `OWN_HEADERS`. */
const responseHeaders = (result: RenderResult): Record<string, string> =>
  Object.fromEntries(Object.entries(result.headers).filter(([name]) => !OWN_HEADERS.has(name)))

/** The `vary` header of a page: the `vary` of the result, with `Accept`. A `*` stays `*`. */
function varyAccept(result: RenderResult): string {
  const vary = result.headers['vary']
  if (!vary) return 'Accept'
  return vary.split(',').some(name => ['accept', '*'].includes(name.trim().toLowerCase()))
    ? vary
    : `${vary}, Accept`
}

const notFoundAnswer = (): PageAnswer => ({
  redirect: false,
  status: 404,
  headers: { 'content-type': 'text/plain; charset=utf-8' },
  html: 'Not Found',
})

/** The form state of the cookie, and the headers that delete the cookie of the scheme. */
interface CookieState {
  formState: { form?: FormState }
  deleteCookie: Record<string, string>
}

/** The state of a form post that failed. The answer deletes the cookie, also a bad one. */
function cookieState(cookie: string | undefined, secure: boolean): CookieState {
  const scheme = { secure }
  const form = readFormCookie(cookie, scheme)
  const name = formCookieName(scheme)
  const hadCookie = (cookie ?? '').split(';').some(part => part.split('=')[0]!.trim() === name)
  return {
    formState: form ? { form } : {},
    deleteCookie: hadCookie
      ? { 'set-cookie': secure ? FORM_COOKIE_DELETE_SECURE : FORM_COOKIE_DELETE }
      : {},
  }
}

/** The page for the browser only, when the renderer is not available. */
function fallbackAnswer(
  page: { request: PageRequest; props: Record<string, unknown>; state: CookieState },
  options: PageHtmlOptions,
): PageAnswer {
  const { request, props, state } = page
  return {
    redirect: false,
    status: request.status ?? 200,
    headers: { 'content-type': HTML, vary: 'Accept', ...state.deleteCookie },
    html: fallbackPageHtml({ url: request.url, props, ...state.formState }, options),
  }
}

/** The props-only answer of a page, with no render. */
function propsOnlyAnswer(
  request: PageRequest,
  props: Record<string, unknown>,
  { formState, deleteCookie }: CookieState,
): PageAnswer {
  const answer = propsAnswer({ url: request.url, props, ...formState }, request.status)
  return {
    redirect: false,
    status: answer.status,
    headers: { ...answer.headers, ...deleteCookie },
    html: answer.body,
  }
}

/** The answer of a result with a 3xx status and a location. The location must be on this site. */
function redirectAnswer(
  result: RenderResult,
  location: string,
  deleteCookie: Record<string, string>,
): PageAnswer {
  if (!isSitePath(location))
    throw new UnsafeRedirectError(
      `veneer: the renderer sent a redirect to a location that is not a path on this site: ${JSON.stringify(location)}`,
    )
  return {
    redirect: true,
    status: result.status,
    headers: { ...responseHeaders(result), ...deleteCookie },
    location,
  }
}

/** The answer of a result: a redirect to a path on this site, or the HTML document. */
function resultAnswer(
  result: RenderResult,
  { formState, deleteCookie }: CookieState,
  page: { status: number | undefined; options: PageHtmlOptions },
): PageAnswer {
  const location = result.headers['location']
  if (result.status >= 300 && result.status < 400 && location !== undefined)
    return redirectAnswer(result, location, deleteCookie)
  return {
    redirect: false,
    status: page.status ?? result.status,
    headers: {
      ...responseHeaders(result),
      'content-type': HTML,
      vary: varyAccept(result),
      ...deleteCookie,
    },
    // The renderer gives the state with no form: the host adds it, after the props.
    html: pageHtml({ ...result, state: { ...result.state, ...formState } }, page.options),
  }
}

/** The options of the document, with only the options that the host has. */
function pageOptionsOf(options: VeneerHostOptions): PageHtmlOptions {
  const pageOptions: PageHtmlOptions = {}
  if (options.assets) pageOptions.assets = options.assets
  if (options.lang !== undefined) pageOptions.lang = options.lang
  if (options.rootId !== undefined) pageOptions.rootId = options.rootId
  return pageOptions
}

/** The name and the props of an island call, after their checks. */
function readIslandCall(call: IslandCall): { name: string; props: Record<string, unknown> } {
  const { name } = call
  if (typeof name !== 'string' || !ISLAND_NAME.test(name)) throw new TypeError(badIslandName(name))
  return { name, props: jsonProps(call.props) }
}

/**
 * The part of each Node host adapter that does not know the framework: the page and the island,
 * with the forwarded headers and the fallback. It is the Node form of `render_veneer` and
 * `veneer_island` of Rails, and of `veneer_django.render` and `veneer_django.island`.
 *
 * - When the URL of the request is not a path on this site (for example `//host/x`), `page()`
 *   gives 404 with the text `Not Found`, and sends no request to the renderer.
 * - `page()` gives the HTML document of `pageHtml()`, with the status of the result, or of the
 *   request. A result with a 3xx status and a `location` gives a redirect. A location that is
 *   not a path on this site throws an `UnsafeRedirectError`.
 * - When the Accept header of the request asks for the props (`wantsProps()`), `page()` sends
 *   no request to the renderer: it gives `propsAnswer()` of the state of the page (the url and
 *   the props) with the status of the request, or 200. A Node host has no CSRF token.
 * - When the request has the form cookie of a form post that failed, the render request, the
 *   state of the page and the props-only answer get its `form`, and the answer deletes the cookie
 *   (`FORM_COOKIE_DELETE`). A bad cookie gives no `form`, and the answer deletes it too. On HTTPS
 *   (`secure`), the cookie is `__Host-veneer-form` and the delete is `FORM_COOKIE_DELETE_SECURE`.
 *   The page reads and deletes only the cookie of its own scheme.
 * - Each HTML document has the header `vary: Accept`, so a cache keeps the HTML and the JSON
 *   apart.
 * - When the renderer throws a `RendererUnavailableError` and `fallback` is on, `page()` gives
 *   the page for the browser only (`fallbackPageHtml()`) with status 200 or the status of the
 *   request, and `island()` gives the markup with an empty body. Each one logs a warning.
 * - Each other error goes up to the adapter, and then to the error path of the framework: a
 *   `RenderRefusedError` (a 4xx of the sidecar), or an error that a renderer in the same process
 *   throws, for example an error in a route template. An in-process renderer is never "not
 *   available".
 */
export function createVeneerHost(options: VeneerHostOptions): VeneerHost {
  const {
    render,
    renderIsland,
    fallback = true,
    forwardHeaders = DEFAULT_FORWARD_HEADERS,
  } = options
  const pageOptions = pageOptionsOf(options)
  const logger = options.logger ?? console

  /** Logs the warning of a fallback. It throws an error that has no fallback. */
  const fallBack = (error: unknown, what: string, requestLogger: VeneerLogger | undefined) => {
    if (!fallback || !isRendererUnavailable(error)) throw error
    ;(requestLogger ?? logger).warn(
      `veneer: the renderer is not available (${error.message}). ` +
        `${what} renders in the browser only.`,
    )
  }

  return {
    async page(request) {
      const { url } = request
      if (!isSitePath(url)) return notFoundAnswer()
      const props = jsonProps(request.props)
      const { accept, cookie } = forwardedHeaders(request.headers, ['accept', 'cookie'])
      const state = cookieState(cookie, request.secure === true)
      if (wantsProps(accept)) return propsOnlyAnswer(request, props, state)
      const headers = forwardedHeaders(request.headers, forwardHeaders)
      let result: RenderResult
      try {
        const renderRequest: RenderRequest = { url, headers, props, ...state.formState }
        result = await render(renderRequest)
      } catch (error) {
        fallBack(error, `The page ${url}`, request.logger)
        return fallbackAnswer({ request, props, state }, pageOptions)
      }
      return resultAnswer(result, state, { status: request.status, options: pageOptions })
    },

    async island(call) {
      const { name, props } = readIslandCall(call)
      if (!renderIsland)
        throw new Error(
          `veneer: the options have no renderIsland, so the host cannot render the island ${name}`,
        )
      const headers = forwardedHeaders(call.headers, forwardHeaders)
      try {
        return (await renderIsland({ name, props, headers })).html
      } catch (error) {
        fallBack(error, `The island ${name}`, call.logger)
        return islandMarkup({ name, props, body: '' })
      }
    },
  }
}
