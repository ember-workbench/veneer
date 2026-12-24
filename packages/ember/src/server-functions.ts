// The client of the server functions. The module that `veneer functions` writes calls
// `serverFunction` for each function of the manifest. The result is an async function that
// sends `POST <prefix><name>` with `{"args": …}` to the host (the wire contract is in
// `packages/ssr/src/functions.ts`). This module imports nothing from Ember and nothing from
// `@veneer-ts/ssr`, so plain JS can call a function, and the browser bundle stays small.
import { refreshPage } from './refresh.js'
import { pageState } from './state.js'

/**
 * The part of a schema of the manifest that the client needs: the keys of an object (in kebab
 * case) and the items of an array. The client renames only these keys.
 */
export interface KeySchema {
  properties?: Record<string, KeySchema>
  items?: KeySchema
}

/**
 * The kind of a refused or failed call: `invalid` (400, 413, 415 or 422), `forbidden` (403),
 * `not-found` (404) and `failed` (500, another status, or no answer).
 */
export type ServerFunctionErrorKind = 'invalid' | 'forbidden' | 'not-found' | 'failed'

const KINDS: readonly ServerFunctionErrorKind[] = ['invalid', 'forbidden', 'not-found', 'failed']

// The host sends no detail of an error, so each kind has one message.
const MESSAGES: Record<ServerFunctionErrorKind, string> = {
  invalid: 'The server refused the call.',
  forbidden: 'You do not have permission to do this.',
  'not-found': 'The server function is not available.',
  failed: 'The server function failed.',
}

/** The error of a server function call. */
export class ServerFunctionError extends Error {
  override name = 'ServerFunctionError'
  /** The kind of the error, from the answer of the host. */
  readonly kind: ServerFunctionErrorKind
  /** The HTTP status of the answer. 0 when the server did not answer. */
  readonly status: number
  /**
   * For a 422: the messages for each field that the schema refuses. The key is the path of the
   * field in camel case (`body`, `author.userId`, `tags.0`). `{}` for each other error.
   */
  readonly fields: Record<string, string[]>

  constructor(
    kind: ServerFunctionErrorKind,
    status: number,
    fields: Record<string, string[]> = {},
    options?: ErrorOptions,
  ) {
    const message =
      status === 0
        ? 'The server did not answer.'
        : status === 422
          ? 'Some fields are not valid.'
          : MESSAGES[kind]
    super(message, options)
    this.kind = kind
    this.status = status
    this.fields = fields
  }
}

/** The error itself, or an error of kind `failed` with the error as its `cause`. */
export const toServerFunctionError = (error: unknown): ServerFunctionError =>
  error instanceof ServerFunctionError
    ? error
    : new ServerFunctionError('failed', 0, {}, { cause: error })

/** An async function that calls one server function of the host. */
export interface ServerFunction<Args, Result> {
  (args: Args): Promise<Result>
  /** The name of the function on the wire, in kebab case, for example `create-comment`. */
  readonly functionName: string
}

/** The value of an answer, and the `refresh` flag of the host. */
export interface FunctionAnswer<Result> {
  value: Result
  refresh: boolean
}

const KEBAB = /^[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*$/
const CAMEL = /^[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)*$/

/** `post-id` to `postId`. The same as `kebabToCamel` of `@veneer-ts/ssr`. */
export function kebabToCamel(name: string): string {
  if (!KEBAB.test(name)) throw new Error(`${JSON.stringify(name)} is not a name in kebab case`)
  return name.replace(/-([a-z])/g, (_, char: string) => char.toUpperCase())
}

/** `postId` to `post-id`. The same as `camelToKebab` of `@veneer-ts/ssr`. */
export function camelToKebab(name: string): string {
  if (!CAMEL.test(name)) throw new Error(`${JSON.stringify(name)} is not a name in camel case`)
  return name.replace(/[A-Z]/g, char => `-${char.toLowerCase()}`)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** True when `object` has the key: an own key, or a getter, but not a key of `Object.prototype`. */
const hasKey = (object: object, key: string): boolean =>
  Object.hasOwn(object, key) || (key in object && !(key in Object.prototype))

/**
 * Copies a value and gives each declared key of each object a new name, as `walk` of
 * `@veneer-ts/ssr` does. It reads the keys of the schema, not the keys of the value, so the
 * object of `(hash …)` works. A key that the schema does not declare, or that is undefined, is
 * not copied.
 */
function walk(
  schema: KeySchema,
  value: unknown,
  read: (kebab: string) => string,
  write: (kebab: string) => string,
): unknown {
  if (Array.isArray(value))
    return schema.items ? value.map(item => walk(schema.items!, item, read, write)) : value
  if (typeof value !== 'object' || value === null || !schema.properties) return value
  const object = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(schema.properties)) {
    const from = read(key)
    if (hasKey(object, from) && object[from] !== undefined)
      out[write(key)] = walk(child, object[from], read, write)
  }
  return out
}

/** The field paths of a 422 in camel case. A segment that is not a kebab name (`0`) stays. */
export function camelFields(fields: Record<string, unknown>): Record<string, string[]> {
  const out = new Map<string, string[]>()
  for (const [path, messages] of Object.entries(fields)) {
    if (!Array.isArray(messages) || !messages.every(item => typeof item === 'string')) continue
    const camel = path
      .split('.')
      .map(part => (KEBAB.test(part) ? kebabToCamel(part) : part))
      .join('.')
    out.set(camel, messages)
  }
  // `Object.fromEntries`: a path such as `__proto__` becomes a key, and does not set the prototype.
  return Object.fromEntries(out)
}

function kindOf(status: number): ServerFunctionErrorKind {
  if ([400, 413, 415, 422].includes(status)) return 'invalid'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not-found'
  return 'failed'
}

let prefix = '/_veneer/fn/'

/**
 * Changes the path prefix of the server functions, for a host that serves them at a different
 * path. The default is `/_veneer/fn/`. Call it one time, before the first call.
 */
export function setServerFunctionPrefix(value: string): void {
  if (!value.endsWith('/'))
    throw new TypeError('the prefix of the server functions must end with "/"')
  prefix = value
}

/** The URL of the endpoint of a function: the prefix and the name, `/_veneer/fn/create-comment`. */
export const functionUrl = (name: string): string => `${prefix}${name}`

/** The headers of a call: the content type, the mark of a call, and the CSRF token of the page. */
function headers(type = 'application/json'): Record<string, string> {
  const out: Record<string, string> = {
    'Content-Type': type,
    'Veneer-Function': '1',
  }
  // Read at each call: the page can boot after this module loads, and a refresh can give a new
  // token.
  const csrf = pageState()?.csrf
  if (csrf !== undefined) out['X-CSRF-Token'] = csrf
  return out
}

type Payload = { json: unknown } | { form: URLSearchParams }

/** The `fetch` options of a call: the JSON of the args, or the body of a form. */
function requestOf(payload: Payload): RequestInit {
  return {
    method: 'POST',
    ...('json' in payload
      ? { headers: headers(), body: JSON.stringify({ args: payload.json }) }
      : { headers: headers('application/x-www-form-urlencoded'), body: payload.form.toString() }),
  }
}

async function bodyOf(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    // A body that is not JSON, for example the page of a proxy: the status gives the kind.
    return undefined
  }
}

/** The error of an answer that is not a success: the kind comes from the body, else the status. */
function errorOf(response: Response, body: unknown): ServerFunctionError {
  const error = isRecord(body) && isRecord(body['error']) ? body['error'] : {}
  const kind = KINDS.find(item => item === error['kind']) ?? kindOf(response.status)
  const fields = isRecord(error['fields']) ? camelFields(error['fields']) : {}
  return new ServerFunctionError(response.ok ? 'failed' : kind, response.status, fields)
}

/**
 * Sends one call (the JSON of the args, or the body of a form), and gives the value with the
 * keys of the host, or throws.
 */
async function send(name: string, payload: Payload): Promise<FunctionAnswer<unknown>> {
  let response: Response
  try {
    response = await globalThis.fetch(functionUrl(name), requestOf(payload))
  } catch (cause) {
    throw new ServerFunctionError('failed', 0, {}, { cause })
  }
  const body = await bodyOf(response)
  if (response.ok && isRecord(body) && body['ok'] === true && 'value' in body)
    return { value: body['value'], refresh: body['refresh'] === true }
  throw errorOf(response, body)
}

// The call with the `refresh` flag of each function. `serverAction` reads it.
const answers = new WeakMap<object, (args: never) => Promise<FunctionAnswer<unknown>>>()

// The form post of each function, with the same answer. `<ServerForm>` reads it.
const forms = new WeakMap<object, (body: URLSearchParams) => Promise<FunctionAnswer<unknown>>>()

/**
 * The form post of a function that `serverFunction` made: it sends the body of a form
 * (`application/x-www-form-urlencoded`), and the host makes the args from the fields. The value
 * has the keys in camel case. On success it loads the data of the page again, as the page after a
 * post with no JavaScript does.
 */
export function formPostOf(
  fn: object,
): ((body: URLSearchParams) => Promise<FunctionAnswer<unknown>>) | undefined {
  return forms.get(fn)
}

/** The call of a function that `serverFunction` made, with the `refresh` flag of the answer. */
export function answerOf<Args, Result>(
  fn: (args: Args) => Promise<Result>,
): ((args: Args) => Promise<FunctionAnswer<Result>>) | undefined {
  return answers.get(fn) as ((args: Args) => Promise<FunctionAnswer<Result>>) | undefined
}

/**
 * Makes the async function of one server function. The module that `veneer functions` writes
 * calls it: you do not call it yourself.
 *
 * - The function sends the args with the keys in kebab case: only the keys of `argsSchema`.
 * - It gives the value with the keys in camel case: only the keys of `resultSchema`.
 * - It throws a `ServerFunctionError` when the host refuses the call, or when the call fails.
 * - When the host asks for a refresh, it loads the data of the page again before it resolves
 *   (`refreshPage()`). A refresh that fails does not reject the call. `serverAction` uses the
 *   same call, so it stays pending until the refresh ends.
 *
 * ```ts
 * const comment = await createComment({ postId: 1, body: 'Hi' })
 * ```
 */
export function serverFunction<Args, Result>(
  name: string,
  argsSchema: KeySchema,
  resultSchema: KeySchema,
): ServerFunction<Args, Result> {
  if (!KEBAB.test(name)) throw new TypeError(`${JSON.stringify(name)} is not a name in kebab case`)
  const answer = async (args: Args): Promise<FunctionAnswer<Result>> => {
    const { value, refresh } = await send(name, {
      json: walk(argsSchema, args, kebabToCamel, key => key),
    })
    if (refresh) await refreshPage()
    return { value: walk(resultSchema, value, key => key, kebabToCamel) as Result, refresh }
  }
  const call = async (args: Args): Promise<Result> => (await answer(args)).value
  answers.set(call, answer)
  forms.set(call, async form => {
    const { value, refresh } = await send(name, { form })
    await refreshPage()
    return { value: walk(resultSchema, value, key => key, kebabToCamel), refresh }
  })
  return Object.assign(call, { functionName: name })
}
