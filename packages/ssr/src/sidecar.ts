import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { checkToken, tokenCheck } from './auth.js'
import type { Render, RenderIsland } from './contract.js'
import { FunctionCallError, functionResultJson, parseForwardedCall } from './functions.js'
import { parseIslandRequest, parseRenderRequest, RenderRequestError } from './parse.js'
import { functionCaller, type FunctionCaller } from './server-function.js'

export interface SidecarOptions {
  /** The renderer, for example `createEmberRenderer({ app })`. */
  render: Render
  /**
   * The island renderer, for example `createIslandRenderer({ islands })`. Without it, the sidecar
   * answers 404 at `/island`.
   */
  renderIsland?: RenderIsland
  /**
   * The module of the server functions that the sidecar runs for a Ruby, Python or PHP host:
   * `import * as functions from './functions.js'`, with each function made by `serverFunction`.
   * Without it, the sidecar answers 404 at `/function`. It needs `token`: a function trusts the
   * `context` of the body, so without a token each host that can connect could call a function
   * as any user.
   */
  functions?: Record<string, unknown>
  /**
   * The time limit of one function call, in milliseconds: a whole number from 1 to 2147483647.
   * The default is 10000. After it, the `signal` of the run aborts and the answer is 500
   * `failed`. A function that does not obey the signal runs on, and holds its place in
   * `maxRunningFunctions` until it ends.
   */
  functionTimeoutMs?: number
  /**
   * The most function calls that run at one time: a whole number from 1 to 2147483647. The
   * default is 8. Over it, the answer is 503, and `onError` gets one error.
   */
  maxRunningFunctions?: number
  /** The largest request body, in bytes. The default is 1 MB. */
  maxBodyBytes?: number
  /** Gets each error of a render. The default writes it to stderr. */
  onError?: (error: unknown) => void
  /**
   * The shared secret of the sidecar and its hosts: 32 or more visible ASCII characters, for
   * example the output of `openssl rand -hex 32`. With a token, each request but `GET /health`
   * must have the header `Authorization: Bearer TOKEN`, else the answer is 401. Without a
   * token, each host that can connect can render. `functions` needs a token.
   */
  token?: string
}

class BodyTooLarge extends Error {}

const readBody = (request: IncomingMessage, limit: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    // Over the limit, the rest of the body is read and dropped, so the 413 answer can go out.
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size <= limit) chunks.push(chunk)
    })
    request.on('end', () =>
      size > limit ? reject(new BodyTooLarge()) : resolve(Buffer.concat(chunks).toString('utf8')),
    )
    request.on('error', reject)
  })

const send = (
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void => sendText(response, status, JSON.stringify(body), headers)

const sendText = (
  response: ServerResponse,
  status: number,
  text: string,
  headers: Record<string, string> = {},
): void => {
  response.writeHead(status, {
    ...headers,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
  })
  response.end(text)
}

/** True for the error of an island renderer that has no island with the name. */
const isIslandNotFound = (error: unknown): error is Error =>
  // By name: a Vite SSR bundle can have its own copy of the class.
  error instanceof Error && error.name === 'IslandNotFoundError'

/** The status and the body text of an answer of `POST /function`. */
type FunctionAnswer = [status: number, text: string]

/**
 * The answer of `POST /function` for its JSON body: the shape (400), the busy check (503), then
 * the steps of the contract (404, 422, 500 or 200), with the time limit on the run.
 */
function functionRoute(
  caller: FunctionCaller,
  timeoutMs: number,
  maxRunning: number,
  onError: (error: unknown) => void,
): Route {
  let running = 0
  // The place of a call is free when its run ends, not when the answer goes out.
  const limit = (name: string, aborter: AbortController) => (run: Promise<unknown>) => {
    running++
    const free = () => {
      running--
    }
    run.then(free, free)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_done, fail) => {
      timer = setTimeout(() => {
        const error = new Error(`the server function ${name} did not end in ${timeoutMs} ms`)
        aborter.abort(error)
        fail(error)
      }, timeoutMs)
    })
    return Promise.race([run, late]).finally(() => clearTimeout(timer))
  }
  return async json => {
    let call
    try {
      call = parseForwardedCall(json)
    } catch (error) {
      if (error instanceof FunctionCallError) return [400, JSON.stringify({ error: error.message })]
      throw error
    }
    const { name, args, context } = call
    if (running >= maxRunning) {
      onError(
        new Error(
          `busy: maxRunningFunctions (${maxRunning}) calls run, so the server function ${name} did not run`,
        ),
      )
      return [503, JSON.stringify({ error: 'busy' })]
    }
    const aborter = new AbortController()
    const outcome = await caller.call({
      name,
      args,
      context: () => context,
      signal: aborter.signal,
      wrap: limit(name, aborter),
    })
    if ('error' in outcome) onError(outcome.error)
    return [outcome.status, functionResultJson(outcome.result)]
  }
}

/** The largest delay of `setTimeout`: a longer delay fires at once. */
const MAX_DELAY = 2_147_483_647

/** The value of a limit option, or the default. A value out of 1 to `MAX_DELAY` throws. */
function limitOption(name: string, value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < 1 || value > MAX_DELAY)
    throw new TypeError(`${name} must be a whole number from 1 to ${MAX_DELAY}, not ${value}`)
  return value
}

/** The request handler of the sidecar: the listener of `createServer()`. */
export type SidecarHandler = (request: IncomingMessage, response: ServerResponse) => Promise<void>

/**
 * The request handler of the render sidecar, with no server: for a host that gives the request
 * and the response, such as a Node function on Vercel. `createSidecar` uses it. The routes and
 * the token check are the same. It throws a `TypeError` for a token that `checkToken` refuses,
 * for `functions` with no token, and for a limit that is not a whole number from 1 to 2147483647.
 */
export function createSidecarHandler(options: SidecarOptions): SidecarHandler {
  const authorized = authorization(options)
  const limit = options.maxBodyBytes ?? 1_000_000
  const onError = options.onError ?? ((error: unknown) => console.error('veneer-sidecar:', error))
  const routes = sidecarRoutes(options, onError)

  return async (request, response) => {
    const path = pathOf(request)
    if (path === '/health') return sendHealth(response)
    // The answer does not tell if the token is missing or bad. The renderer never gets the
    // headers of this request: it gets the `headers` of the JSON body only.
    if (!authorized(request.headers.authorization))
      return send(response, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' })
    const route = routes.get(path)
    if (!route) return send(response, 404, { error: 'not found' })
    if (request.method !== 'POST') return send(response, 405, { error: 'use POST' })

    const body = await readJsonBody(request, limit)
    if (!body.ok) return send(response, body.status, { error: body.error })
    sendText(response, ...(await route(body.json)))
  }
}

/** The check of the `Authorization` header: always true with no token. `functions` need a token. */
function authorization({
  token,
  functions,
}: SidecarOptions): (authorization: string | undefined) => boolean {
  if (token !== undefined) {
    checkToken(token)
    return tokenCheck(token)
  }
  if (functions)
    throw new TypeError(
      'veneer-sidecar: functions need a token: without it, each host that can connect can call a function with any context',
    )
  return () => true
}

const pathOf = (request: IncomingMessage): string => (request.url ?? '/').split('?')[0]!

/** The routes of the sidecar, by path. */
function sidecarRoutes(
  options: SidecarOptions,
  onError: (error: unknown) => void,
): ReadonlyMap<string, Route> {
  const { render, renderIsland, functions } = options
  const routes = new Map<string, Route>()
  routes.set(
    '/render',
    renderRoute(json => render(parseRenderRequest(json)), onError, false),
  )
  if (renderIsland)
    routes.set(
      '/island',
      renderRoute(json => renderIsland(parseIslandRequest(json)), onError, true),
    )
  if (functions)
    routes.set(
      '/function',
      functionRoute(
        functionCaller(functions),
        limitOption('functionTimeoutMs', options.functionTimeoutMs, 10_000),
        limitOption('maxRunningFunctions', options.maxRunningFunctions, 8),
        onError,
      ),
    )
  return routes
}

function sendHealth(response: ServerResponse): void {
  response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
  response.end('ok')
}

/** A route: the JSON of the body to the status and the body text of the answer. */
type Route = (json: unknown) => Promise<FunctionAnswer>

/**
 * The route of a render: 200 with the result, 400 for a bad request, 404 for an island that
 * does not exist (`island` routes only), or 500 with no detail. It gives the error to `onError`.
 */
function renderRoute(
  run: (json: unknown) => Promise<unknown>,
  onError: (error: unknown) => void,
  island: boolean,
): Route {
  const answer = (status: number, body: unknown): FunctionAnswer => [status, JSON.stringify(body)]
  return async json => {
    try {
      return answer(200, await run(json))
    } catch (error) {
      if (error instanceof RenderRequestError) return answer(400, { error: error.message })
      if (island && isIslandNotFound(error)) return answer(404, { error: error.message })
      onError(error)
      return answer(500, { error: 'the render failed' })
    }
  }
}

type JsonBody = { ok: true; json: unknown } | { ok: false; status: number; error: string }

/** The JSON of the body of a request, or the status and the message of a refusal (413, 400). */
async function readJsonBody(request: IncomingMessage, limit: number): Promise<JsonBody> {
  let text: string
  try {
    text = await readBody(request, limit)
  } catch (error) {
    if (error instanceof BodyTooLarge)
      return { ok: false, status: 413, error: 'the body is too large' }
    // The client disconnected. No client gets the answer, but a rejection of the handler is an
    // unhandled rejection in `createServer`, and that stops the process.
    return { ok: false, status: 400, error: 'the body stopped before its end' }
  }
  try {
    return { ok: true, json: JSON.parse(text) }
  } catch {
    return { ok: false, status: 400, error: 'the body is not JSON' }
  }
}

/**
 * The render sidecar: a Node HTTP server next to the Rails or Django server. The host posts a
 * `RenderRequest` as JSON to `POST /render` and gets a `RenderResult`. With `renderIsland`, the
 * host posts an `IslandRequest` to `POST /island` and gets an `IslandResult`. With `functions`,
 * the host posts `{"name", "args", "context"}` to `POST /function` and gets the status and the
 * body of the server function contract. `GET /health`
 * answers `ok`. With `token`, each other request must have the token: the sidecar checks it
 * before the path, the method and the body. A missing or bad token gives 401, with no detail.
 * Without `token`, listen on a loopback address only: the sidecar trusts each host that can
 * connect. `functions` needs a token. It throws a `TypeError` as `createSidecarHandler` does.
 */
export function createSidecar(options: SidecarOptions): Server {
  return createServer(createSidecarHandler(options))
}
