// The Express adapter of Veneer. Express 5 API: https://expressjs.com/en/5x/api.html
// (`req.originalUrl`, `res.status`, `res.set`, `res.send`, `res.redirect`).
import type { Request, RequestHandler, Response } from 'express'
import {
  createFunctionHandler,
  createVeneerHost,
  functionsMiddleware,
  type PageAnswer,
  type PageRequest,
  type VeneerFunctionOptions,
  type VeneerHostOptions,
} from '@veneer-ts/ssr'

/** The options of `createVeneer`: the pages, and the server functions. */
export interface VeneerOptions extends VeneerHostOptions, VeneerFunctionOptions<Request> {}

/** The options of one page. */
export interface RenderOptions {
  /** The status of the page. It replaces the status of the app, but not of a redirect. */
  status?: number
}

/** Veneer for the routes of an Express app. */
export interface ExpressVeneer {
  /**
   * Renders the page of the request with the Ember app, and sends it: the HTML document with
   * the status and the headers of the result, or a redirect. The app gets `req.originalUrl`,
   * the forwarded headers and the props. When the renderer is not available, it sends the page
   * for the browser only. Each other error rejects the promise: Express 5 then calls the error
   * handlers. With Express 4, give the error to `next`.
   */
  render(
    req: Request,
    res: Response,
    props?: Record<string, unknown>,
    options?: RenderOptions,
  ): Promise<void>
  /**
   * The markup of one island, for a template of the host. Render it before `res.render()`, and
   * give it to the template as a local.
   */
  island(req: Request, name: string, props?: Record<string, unknown>): Promise<string>
  /**
   * The middleware of the server functions: `POST /_veneer/fn/<name>`. Each other request goes
   * to the next handler. Use it before `express.json()` and `express.urlencoded()`: it reads the
   * body with its 64 KB limit.
   */
  functions(): RequestHandler
}

/** The request of one page, from the Express request and the data of the call. */
function pageRequest(req: Request, page: Pick<PageRequest, 'props' | 'status'>): PageRequest {
  return {
    url: req.originalUrl,
    headers: req.headers,
    // The scheme picks the name of the form cookie. Behind a TLS proxy, set `trust proxy`.
    secure: req.protocol === 'https',
    ...page,
  }
}

/**
 * Sets the headers of the answer on the response. `res.setHeader` and a Buffer keep the
 * Content-Type as it is: `res.set` and `res.send` of a string add `charset=utf-8` to
 * `application/json`
 * (https://github.com/expressjs/express/blob/v5.3.0/lib/response.js, `res.header` and `res.send`).
 */
function setAnswerHeaders(res: Response, headers: Record<string, string>): void {
  for (const [name, value] of Object.entries(headers)) {
    // `setHeader` replaces: keep each cookie that the app set before the render.
    const before = name === 'set-cookie' ? res.getHeader(name) : undefined
    res.setHeader(name, before === undefined ? value : [before].flat().map(String).concat(value))
  }
}

/** Sends the redirect or the HTML document of the answer. */
function sendAnswer(res: Response, answer: PageAnswer): void {
  if (answer.redirect) res.redirect(answer.status, answer.location)
  else res.status(answer.status).send(Buffer.from(answer.html))
}

/**
 * Veneer for Express:
 *
 * ```ts
 * const veneer = createVeneer({ render, renderIsland, assets: { scripts: ['/assets/app.js'] } })
 * app.get('/posts/:id', async (req, res) => {
 *   await veneer.render(req, res, { post: await loadPost(req.params.id) })
 * })
 * ```
 */
export function createVeneer(options: VeneerOptions): ExpressVeneer {
  const host = createVeneerHost(options)
  const { functions, allowedOrigins, logger, context } = options
  const handler = functions && createFunctionHandler({ functions, allowedOrigins, logger })
  return {
    async render(req, res, props, renderOptions = {}) {
      const answer = await host.page(pageRequest(req, { props, status: renderOptions.status }))
      setAnswerHeaders(res, answer.headers)
      sendAnswer(res, answer)
    },
    island: (req, name, props) => host.island({ name, props, headers: req.headers }),
    functions() {
      if (!handler) throw new Error('veneer.functions(): give the functions option to createVeneer')
      return functionsMiddleware<Request>(handler, context)
    },
  }
}
