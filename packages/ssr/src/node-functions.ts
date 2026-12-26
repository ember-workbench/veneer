// The server functions on a Node `http` server: a Web `Request` for an `IncomingMessage`, and a
// middleware with the signature of Connect and Express. The Express, Fastify and NestJS adapters
// use them. The root entry exports them; `@veneer-ts/ssr/fetch` does not.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Readable } from 'node:stream'
import type { TLSSocket } from 'node:tls'
import { FUNCTION_PREFIX } from './functions.js'
import type { FunctionHandler } from './server-function.js'

/** The headers of a Node request as Web `Headers`. */
function webHeaders(req: IncomingMessage): Headers {
  const headers = new Headers()
  for (const [name, value = []] of Object.entries(req.headers))
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item)
  return headers
}

/** A Node stream as a Web stream. After a cancel, it reads and drops the rest. */
function webStream(body: Readable): ReadableStream<Uint8Array> {
  let open = true
  return new ReadableStream<Uint8Array>({
    start(controller) {
      body.on('data', (chunk: Buffer) => {
        if (open) controller.enqueue(new Uint8Array(chunk))
      })
      body.on('end', () => {
        if (open) controller.close()
      })
      body.on('error', error => {
        if (open) controller.error(error)
      })
    },
    cancel() {
      open = false
    },
  })
}

/**
 * A Web `Request` for a Node request. `url` is the full URL (the site of the request gives the
 * Origin check). `body` is the stream of the body: the request itself by default. The handler
 * reads it with its size limit. When the handler stops, the rest of the body is read and dropped,
 * so the socket stays open for the answer.
 */
export function nodeFunctionRequest(
  req: IncomingMessage,
  url: string,
  body: Readable = req,
): Request {
  // `duplex: 'half'` is necessary for a stream body in Node (undici), and the DOM types of
  // TypeScript do not have it yet: https://fetch.spec.whatwg.org/#dom-requestinit-duplex
  const init: RequestInit & { duplex: 'half' } = {
    method: req.method ?? 'POST',
    headers: webHeaders(req),
    body: webStream(body),
    duplex: 'half',
  }
  return new Request(url, init)
}

/**
 * Sends the `Response` of the handler on a Node response. When the handler did not read all of
 * the body of `req` (a refusal, or a body over the limit), the answer closes the connection, so
 * Node does not read the rest.
 */
export async function sendFunctionResponse(
  response: Response,
  res: ServerResponse,
  req: IncomingMessage,
): Promise<void> {
  const text = await response.text()
  const headers = Object.fromEntries(response.headers)
  res.writeHead(response.status, req.complete ? headers : { ...headers, connection: 'close' })
  res.end(text)
}

/** A Node request of Express or Connect: `protocol` and `originalUrl` are there in Express. */
export type NodeFunctionMessage = IncomingMessage & { protocol?: string; originalUrl?: string }

/** The full URL of a request: the site, and the path before a framework changed it. */
function fullUrl(req: NodeFunctionMessage): string {
  const protocol = req.protocol ?? ((req.socket as TLSSocket).encrypted ? 'https' : 'http')
  return `${protocol}://${req.headers.host ?? 'host.invalid'}${req.originalUrl ?? req.url}`
}

/**
 * A middleware for `POST /_veneer/fn/<name>`. Each other request goes to `next`. Put it before
 * a body parser (`express.json()`): it reads the body itself, with the size limit.
 */
export function functionsMiddleware<Req extends NodeFunctionMessage>(
  handler: FunctionHandler,
  context?: (req: Req) => unknown,
): (req: Req, res: ServerResponse, next: (error?: unknown) => void) => void {
  return (req, res, next) => {
    // `req.url` is the path under the mount point of the middleware.
    const path = (req.url ?? '/').split('?')[0]!
    if (req.method !== 'POST' || !path.startsWith(FUNCTION_PREFIX)) return next()
    if (req.readableEnded)
      return next(
        new Error(
          'veneer.functions(): a body parser read the body first: put it before express.json()',
        ),
      )
    const name = path.slice(FUNCTION_PREFIX.length)
    handler(nodeFunctionRequest(req, fullUrl(req)), name, context && (() => context(req)))
      .then(response => sendFunctionResponse(response, res, req))
      .catch(next)
  }
}
