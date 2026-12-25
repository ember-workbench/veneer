import type { IslandResult, Render, RenderIsland, RenderResult } from './contract.js'
import { RendererUnavailableError, RenderRefusedError } from './errors.js'
import { badIslandName, ISLAND_NAME, isPlainObject } from './island.js'

/** The URL of the sidecar when the options have none: the default of Rails and Django. */
export const DEFAULT_SIDECAR_URL = 'http://127.0.0.1:4300'

export interface SidecarClientOptions {
  /** The URL of the render sidecar. The default is `http://127.0.0.1:4300`. */
  url?: string
  /** The time limit of each request, in milliseconds: to connect and to read. The default is 2000. */
  timeout?: number
  /** The fetch function. The default is the global `fetch`. */
  fetch?: typeof globalThis.fetch
  /**
   * The token of the sidecar (`VENEER_SIDECAR_TOKEN` or `--token-file` of `veneer-sidecar`).
   * Each request then has the header `Authorization: Bearer TOKEN`. With no token or an empty
   * token, the requests have no `Authorization` header. The client does not read an env var:
   * give it the token, for example `process.env.VENEER_TOKEN` or a secret of the Worker.
   */
  token?: string
}

/** A renderer and an island renderer that call a sidecar over HTTP. */
export interface SidecarClient {
  /** `POST /render`. It is a `Render`: give it to a host adapter. */
  render: Render
  /** `POST /island`. It is a `RenderIsland`. */
  renderIsland: RenderIsland
  /** True when `GET /health` answers 200. It does not throw. */
  healthy(): Promise<boolean>
}

/**
 * A client of the render sidecar (`createSidecar`, `veneer-sidecar`) over HTTP, with the global
 * `fetch`. It uses no Node API, so a host on Node, Bun, Deno or an edge runtime can render with
 * a sidecar that runs as its own process. It is the Node form of `Veneer::Client` (Rails) and
 * `veneer_django.client` (Django).
 *
 * - A 4xx answer throws a `RenderRefusedError` with the message of the sidecar. For a 401, the
 *   message tells that the client has no token, or that its token is incorrect.
 * - No message of an error has the token. A token with a character that is not visible ASCII
 *   throws a `TypeError` at once, with no token in the message.
 * - A refused connection, the time limit, a 5xx answer, a body that is not JSON and an answer
 *   that does not keep the contract throw a `RendererUnavailableError`: the adapters then fall
 *   back to the page for the browser.
 * - `renderIsland` throws a `TypeError` for a bad name or props that are not an object, and then
 *   sends no request.
 */
export function createSidecarClient(options: SidecarClientOptions = {}): SidecarClient {
  const base = sidecarUrl(options.url ?? DEFAULT_SIDECAR_URL)
  const timeout = options.timeout ?? 2000
  const fetch = options.fetch ?? globalThis.fetch
  const token = clientToken(options.token)
  const authorization: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {}

  /** Sends one request. A failure with no answer throws a `RendererUnavailableError`. */
  async function send(path: string, init: RequestInit): Promise<{ status: number; text: string }> {
    try {
      const response = await fetch(`${base}${path}`, {
        ...init,
        signal: AbortSignal.timeout(timeout),
      })
      return { status: response.status, text: await response.text() }
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError')
        throw new RendererUnavailableError(
          `the sidecar at ${base} did not answer in ${timeout} ms`,
          {
            cause: error,
          },
        )
      throw new RendererUnavailableError(
        `the sidecar at ${base} is not available: ${reason(error)}`,
        {
          cause: error,
        },
      )
    }
  }

  /** Posts the payload as JSON. Returns the parsed JSON of a 2xx answer. */
  async function post(path: string, payload: unknown): Promise<unknown> {
    const { status, text } = await send(path, {
      method: 'POST',
      headers: { ...authorization, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
    })
    if (status >= 200 && status < 300) return answerJson(text)
    // The answer of the sidecar to a missing or bad token has no detail: the client knows if it
    // sent a token.
    if (status === 401) throw new RenderRefusedError(token ? BAD_TOKEN : NO_TOKEN, status)
    throw answerError(status, errorMessage(text))
  }

  return {
    render: async request => renderResult(await post('/render', request)),
    renderIsland: async ({ name, props, headers }) => {
      if (typeof name !== 'string' || !ISLAND_NAME.test(name))
        throw new TypeError(badIslandName(name))
      if (!isPlainObject(props)) throw new TypeError('props must be an object')
      return islandResult(await post('/island', { name, props, headers }))
    },
    healthy: async () => {
      try {
        return (await send('/health', { method: 'GET', headers: authorization })).status === 200
      } catch {
        return false
      }
    },
  }
}

/** The JSON of a 2xx answer. */
function answerJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new RendererUnavailableError('the sidecar sent a body that is not JSON', {
      cause: error,
    })
  }
}

/** The error of an answer that is not a 2xx: a refusal for a 4xx, else not available. */
const answerError = (status: number, message: string | undefined): Error =>
  status >= 400 && status < 500
    ? new RenderRefusedError(message ?? `the sidecar answered ${status}`, status)
    : new RendererUnavailableError(
        [`the sidecar answered ${status}`, message].filter(Boolean).join(': '),
      )

const NO_TOKEN =
  'the sidecar answered 401: the client has no token. Give the client the token of the sidecar.'
const BAD_TOKEN =
  'the sidecar answered 401: the token of the client is incorrect. Give the client the token of the sidecar.'

/**
 * The token of the options, or undefined for no token or an empty token. It throws a `TypeError`
 * for a token that cannot go in a header as it is. The message does not show the token: the
 * error of `fetch` for a bad header shows the value of the header.
 */
function clientToken(token: unknown): string | undefined {
  if (token === undefined || token === '') return undefined
  if (typeof token !== 'string' || !/^[\x21-\x7e]+$/.test(token))
    throw new TypeError('the token must be a string of visible ASCII characters, with no space')
  return token
}

/** The URL of the sidecar with no `/` at the end. It throws a `TypeError` for a bad URL. */
function sidecarUrl(url: string): string {
  let protocol: string | undefined
  try {
    protocol = new URL(url).protocol
  } catch {
    protocol = undefined
  }
  if (protocol !== 'http:' && protocol !== 'https:')
    throw new TypeError(
      `the sidecar URL must be an http or https URL, for example ${DEFAULT_SIDECAR_URL}: ${JSON.stringify(url)}`,
    )
  return url.replace(/\/+$/, '')
}

/** The cause of a failed fetch: Node puts the system error (ECONNREFUSED) in `cause`. */
function reason(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const { cause } = error
  if (cause instanceof Error) {
    const code = 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined
    return code && !cause.message.includes(code) ? `${cause.message} (${code})` : cause.message
  }
  return error.message
}

/** The `error` of a JSON answer of the sidecar, or the start of the text of the answer. */
function errorMessage(text: string): string | undefined {
  try {
    const value: unknown = JSON.parse(text)
    if (isPlainObject(value) && typeof value['error'] === 'string') return value['error']
  } catch {
    // Not JSON: the text itself is the message.
  }
  return text.trim().slice(0, 200) || undefined
}

const isTextMap = (value: unknown): value is Record<string, string> =>
  isPlainObject(value) && Object.values(value).every(item => typeof item === 'string')

const isRenderState = (state: unknown): state is { url: string; props: Record<string, unknown> } =>
  isPlainObject(state) && typeof state['url'] === 'string' && isPlainObject(state['props'])

const invalidResult = (field: string) =>
  new RendererUnavailableError(
    `the sidecar sent a result that does not keep the contract: ${field}`,
  )

/** The fields of a render result, in the order of the check, with the test of each. */
const RESULT_FIELDS: [string, (value: unknown) => boolean][] = [
  ['status', value => typeof value === 'number' && Number.isInteger(value)],
  ['head', value => typeof value === 'string'],
  ['body', value => typeof value === 'string'],
  ['headers', isTextMap],
  ['state', isRenderState],
]

/** Reads a render result, as `Veneer::Result.from_json` of Rails does. */
function renderResult(value: unknown): RenderResult {
  if (!isPlainObject(value)) throw invalidResult('result')
  const bad = RESULT_FIELDS.find(([field, valid]) => !valid(value[field]))
  if (bad) throw invalidResult(bad[0])
  const { status, head, body, headers, state } = value as unknown as RenderResult
  return {
    status,
    head,
    body,
    headers: Object.fromEntries(
      Object.entries(headers).map(([name, header]) => [name.toLowerCase(), header]),
    ),
    state: { url: state.url, props: state.props },
  }
}

/** Reads an island result. */
function islandResult(value: unknown): IslandResult {
  const invalid = (field: string) =>
    new RendererUnavailableError(
      `the sidecar sent an island that does not keep the contract: ${field}`,
    )
  if (!isPlainObject(value)) throw invalid('result')
  if (value['status'] !== 200) throw invalid('status')
  if (typeof value['html'] !== 'string') throw invalid('html')
  return { status: 200, html: value['html'] }
}
