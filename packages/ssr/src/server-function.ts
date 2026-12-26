// The server functions of a Node host: `serverFunction` declares one with a Standard Schema
// library (Zod 4.2 or later, Valibot, ArkType), `functionManifest` writes the manifest, and
// `createFunctionHandler` answers each call, from a Web `Request` to a Web `Response`. Each Node
// adapter uses this handler. The module imports no Node built-in, so `@veneer-ts/ssr/fetch`
// exports it.
//
// The Standard JSON Schema interface: https://standardschema.dev/json-schema (the copy in Zod is
// `zod/v4/core/standard-schema.ts`). The library gives the JSON Schema only. The Veneer check
// (`checkFunctionArgs`, `shapeResult`) checks each value, so each host gives the same answer.
import type {
  FunctionManifest,
  FunctionObjectSchema,
  FunctionResult,
  ManifestFunction,
} from './contract.js'
import {
  camelToKebab,
  checkFunctionArgs,
  FORM_CONTENT_TYPE,
  formArgs,
  formCookie,
  formValues,
  functionResultJson,
  isFunctionName,
  kebabToCamel,
  ManifestError,
  MAX_FUNCTION_BODY_BYTES,
  parseFormBody,
  parseFunctionBody,
  parseManifest,
  renameKeys,
  returnPath,
  shapeResult,
  type FormFields,
} from './functions.js'
import type { VeneerLogger } from './host.js'
import { isPlainObject } from './island.js'

/** A schema that gives its JSON Schema: the Standard JSON Schema interface, version 1. */
export interface StandardJSONSchema<Input = unknown, Output = Input> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly types?: { readonly input: Input; readonly output: Output } | undefined
    readonly jsonSchema: {
      readonly input: (options: { readonly target: string }) => Record<string, unknown>
      readonly output: (options: { readonly target: string }) => Record<string, unknown>
    }
  }
}

type InputOf<S extends StandardJSONSchema> = NonNullable<S['~standard']['types']>['input']
type OutputOf<S extends StandardJSONSchema> = NonNullable<S['~standard']['types']>['output']

/** The second argument of `run`. */
export interface FunctionTools<C> {
  /** The value of the `context` option of the adapter, for this request. */
  context: C
  /** Asks the page to load its data again after the call. */
  refresh(): void
  /**
   * Aborts when the call stops: in the sidecar at `functionTimeoutMs`; on a Node host, the
   * `signal` of the `Request`. A function that does slow work gives it to `fetch` or a database
   * client, or checks it, and stops when it aborts. The signal does not stop CPU work that holds
   * the event loop.
   */
  signal: AbortSignal
}

/** A server function. `serverFunction` makes one. */
export interface ServerFunction<
  A extends StandardJSONSchema = StandardJSONSchema,
  R extends StandardJSONSchema = StandardJSONSchema,
  C = unknown,
> {
  /** The schema of the args: an object schema. The manifest gets its input JSON Schema. */
  readonly args: A
  /** The schema of the value. The manifest gets its output JSON Schema. */
  readonly result: R
  /**
   * Runs the function with the checked args, with camel case keys. The library of the schema
   * does not parse the args, so a transform or a default of the schema does not apply.
   */
  readonly run: (args: InputOf<A>, tools: FunctionTools<C>) => OutputOf<R> | Promise<OutputOf<R>>
}

// `Symbol.for`: the `veneer manifest` command and the app can load two copies of this module.
const BRAND = Symbol.for('veneer-ts.server-function')

/**
 * Declares a server function. Export it from a module of functions: the name of the export, in
 * camel case, gives the name on the wire, in kebab case (`createComment` is `create-comment`).
 */
export function serverFunction<A extends StandardJSONSchema, R extends StandardJSONSchema, C>(
  definition: ServerFunction<A, R, C>,
): ServerFunction<A, R, C> {
  for (const key of ['args', 'result'] as const)
    if (typeof definition[key]?.['~standard']?.jsonSchema?.input !== 'function')
      throw new TypeError(
        `${key} must give its JSON Schema (~standard.jsonSchema): use Zod 4.2 or later, or a different Standard JSON Schema library`,
      )
  const { args, result, run } = definition
  return Object.freeze({ args, result, run, [BRAND]: true })
}

/** True for a value that `serverFunction` made. */
export const isServerFunction = (value: unknown): value is ServerFunction =>
  typeof value === 'object' && value !== null && Reflect.get(value, BRAND) === true

// ---------- from the JSON Schema of the library to the subset ----------

const ANNOTATIONS = new Set(['$schema', 'title', 'description'])
const SAFE = Number.MAX_SAFE_INTEGER

function renameKey(key: unknown, path: string): string {
  try {
    return camelToKebab(String(key))
  } catch (error) {
    throw new ManifestError(`${path}: ${(error as Error).message}`)
  }
}

/**
 * A JSON Schema of a library, in the form of the subset: no annotations, the keys of each object
 * in kebab case, an enum with no type, `[<type>, "null"]` for a nullable value, and an integer
 * with no safe integer bounds. It does not check the subset: `parseManifest` does, and refuses
 * each key that is left (`format`, `exclusiveMinimum`, `default`, `$ref`).
 */
function toSubset(value: unknown, path: string): unknown {
  if (!isPlainObject(value)) return value
  const out = withoutAnnotations(value)
  const nullable = nullableSubset(out, path)
  if (nullable !== undefined) return nullable
  if ('enum' in out) delete out['type']
  if (out['type'] === 'integer') dropSafeBounds(out)
  if ('items' in out) out['items'] = toSubset(out['items'], `${path}.items`)
  if (out['type'] === 'object') objectSubset(out, path)
  return out
}

const withoutAnnotations = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !ANNOTATIONS.has(key)))

/** An integer with the bounds of the safe integers has no bounds in the subset. */
function dropSafeBounds(out: Record<string, unknown>): void {
  if (out['minimum'] === -SAFE) delete out['minimum']
  if (out['maximum'] === SAFE) delete out['maximum']
}

const isNullSchema = (item: unknown): boolean =>
  isPlainObject(item) && item['type'] === 'null' && Object.keys(item).length === 1

/** The schema of the pair that is not `{type: "null"}`, or undefined when no schema is it. */
function notNullOf([first, second]: unknown[]): unknown {
  if (isNullSchema(second)) return first
  return isNullSchema(first) ? second : undefined
}

/**
 * The subset form of `anyOf: [<schema>, {type: "null"}]` (in any order), or undefined when
 * `out` has no such `anyOf`. An enum cannot be null.
 */
function nullableSubset(out: Record<string, unknown>, path: string): unknown {
  const anyOf = out['anyOf']
  if (!Array.isArray(anyOf) || anyOf.length !== 2) return undefined
  const inner = toSubset(notNullOf(anyOf), path)
  if (isPlainObject(inner) && 'enum' in inner)
    throw new ManifestError(`${path}: an enum cannot be null`)
  if (!isPlainObject(inner) || typeof inner['type'] !== 'string') return undefined
  delete out['anyOf']
  return { ...out, ...inner, type: [inner['type'], 'null'] }
}

/** Gives the keys of an object schema the kebab case, and a default `additionalProperties`. */
function objectSubset(out: Record<string, unknown>, path: string): void {
  const properties = isPlainObject(out['properties']) ? out['properties'] : {}
  out['properties'] = Object.fromEntries(
    Object.entries(properties).map(([key, child]) => {
      const name = renameKey(key, path)
      return [name, toSubset(child, `${path}.properties.${name}`)]
    }),
  )
  const required = out['required'] ?? []
  out['required'] = Array.isArray(required) ? required.map(key => renameKey(key, path)) : required
  out['additionalProperties'] ??= false
}

function jsonSchemaOf(schema: StandardJSONSchema, io: 'input' | 'output', path: string): unknown {
  try {
    return toSubset(schema['~standard'].jsonSchema[io]({ target: 'draft-2020-12' }), path)
  } catch (error) {
    if (error instanceof ManifestError) throw error
    throw new ManifestError(`${path}: ${(error as Error).message}`)
  }
}

/** The server functions of a module, by their names on the wire. */
function functionsOf(functions: Record<string, unknown>): Map<string, ServerFunction> {
  const found = new Map<string, ServerFunction>()
  for (const [key, value] of Object.entries(functions)) {
    if (!isServerFunction(value)) continue
    let name: string
    try {
      name = camelToKebab(key)
    } catch {
      throw new ManifestError(
        `the export "${key}" must have a name in camel case, for example createComment`,
      )
    }
    found.set(name, value)
  }
  return found
}

/**
 * The manifest of the server functions of a module (`import * as functions`): each export that
 * `serverFunction` made. Other exports are ignored. It throws a `ManifestError` that names the
 * path when a schema has a part that the subset does not have. `manifestJson` gives its bytes.
 * `runtime` is the runtime of each entry: `host` (the default) for the functions of a Node host,
 * `js` for the functions that the render sidecar runs for a Ruby, Python or PHP host.
 */
export function functionManifest(
  functions: Record<string, unknown>,
  runtime: ManifestFunction['runtime'] = 'host',
): FunctionManifest {
  return parseManifest({
    version: 1,
    functions: [...functionsOf(functions)].map(([name, fn]) => ({
      name,
      runtime,
      args: jsonSchemaOf(fn.args, 'input', `${name}.args`),
      result: jsonSchemaOf(fn.result, 'output', `${name}.result`),
    })),
  })
}

// ---------- the call ----------

/** The status and the answer of a call. `error` is there when the function failed (500). */
export interface CallOutcome {
  status: number
  result: FunctionResult
  error?: unknown
}

/** What `FunctionCaller.call` needs for one call. */
export interface CallInput {
  name: string
  args: Record<string, unknown>
  context: () => unknown
  signal: AbortSignal
  wrap?: (run: Promise<unknown>) => Promise<unknown>
}

/** The steps of a call after the body: `has` for the name, `call` for the rest. */
export interface FunctionCaller {
  /** True for the name on the wire of a function of the module. */
  has(name: string): boolean
  /** The args schema of a function of the module, for a form post. */
  args(name: string): FunctionObjectSchema | undefined
  /**
   * The name (404), the args (422), then the run with the context and the result (500 on an
   * error, with no detail). The run gets `signal`. `wrap` gets the promise of the run, for
   * example to add a time limit.
   */
  call(input: CallInput): Promise<CallOutcome>
}

const refusal = (kind: 'forbidden' | 'not-found' | 'invalid' | 'failed'): FunctionResult => ({
  ok: false,
  error: { kind },
})

/**
 * The calls of the server functions of a module. The Node handler and the sidecar use it. It
 * converts each schema when it starts, so a schema that the subset does not have throws a
 * `ManifestError` here, not on a call.
 */
export function functionCaller(functions: Record<string, unknown>): FunctionCaller {
  const runs = functionsOf(functions)
  const entries = new Map<string, ManifestFunction>(
    functionManifest(functions).functions.map(entry => [entry.name, entry]),
  )
  const has = (name: string) => isFunctionName(name) && entries.has(name)
  return {
    has,
    args: name => (has(name) ? entries.get(name)!.args : undefined),
    async call({ name, args, context, signal, wrap = run => run }) {
      if (!has(name)) return { status: 404, result: refusal('not-found') }
      const entry = entries.get(name)!
      const checked = checkFunctionArgs(entry.args, args)
      if (!checked.ok)
        return {
          status: 422,
          result: { ok: false, error: { kind: 'invalid', fields: checked.fields } },
        }
      let refresh = false
      try {
        // In a promise chain, so a `run` that throws at once also gives a rejected promise.
        const run = Promise.resolve().then(async () =>
          runs.get(name)!.run(renameKeys(entry.args, checked.value, kebabToCamel), {
            context: await context(),
            refresh: () => {
              refresh = true
            },
            signal,
          }),
        )
        const value = await wrap(run)
        return {
          status: 200,
          result: { ok: true, value: shapeResult(entry.result, value, kebabToCamel), refresh },
        }
      } catch (error) {
        return { status: 500, result: refusal('failed'), error }
      }
    },
  }
}

// ---------- the handler ----------

/** The options of the server functions of a Node adapter. */
export interface FunctionHandlerOptions {
  /** The module of functions: `import * as functions from './functions.js'`. */
  functions: Record<string, unknown>
  /**
   * The origins of other sites that can call the functions, for example
   * `['https://blog.example']`. The site of the request can always call them.
   */
  allowedOrigins?: readonly string[]
  /** Gets the error of a function that throws. The default is `console`. */
  logger?: VeneerLogger
}

/** The server function options of a Node adapter. `R` is the request of the framework. */
export interface VeneerFunctionOptions<R> {
  /**
   * The module of server functions: `import * as functions from './functions.js'`. The adapter
   * adds the endpoint `POST /_veneer/fn/<name>` for them.
   */
  functions?: Record<string, unknown>
  /** The origins of other sites that can call the functions. The site can always call them. */
  allowedOrigins?: readonly string[]
  /** Gives the context of each function from the request of the framework, for example the user. */
  context?: (request: R) => unknown
}

/**
 * Answers one call: `request` is a POST to the endpoint, `name` is the name of the function on
 * the wire (the `:name` of the route), and `context` gives the context of the function. The
 * handler calls `context` only after each check passes.
 */
export type FunctionHandler = (
  request: Request,
  name: string,
  context?: () => unknown,
) => Promise<Response>

const HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' }
const answer = (status: number, result: FunctionResult): Response =>
  new Response(functionResultJson(result), { status, headers: HEADERS })
const refuse = (status: number, kind: 'forbidden' | 'not-found' | 'invalid' | 'failed') =>
  answer(status, refusal(kind))

/**
 * The bytes of a body, or `undefined` when it has more than `MAX_FUNCTION_BODY_BYTES`. It counts
 * the bytes while it reads, and does not trust `Content-Length`.
 */
async function readBody(body: ReadableStream<Uint8Array> | null): Promise<Uint8Array | undefined> {
  const bytes = new Uint8Array(MAX_FUNCTION_BODY_BYTES)
  let size = 0
  if (body === null) return bytes.subarray(0, 0)
  const reader = body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return bytes.subarray(0, size)
    if (size + value.byteLength > MAX_FUNCTION_BODY_BYTES) {
      await reader.cancel()
      return undefined
    }
    bytes.set(value, size)
    size += value.byteLength
  }
}

function logFailure(logger: VeneerLogger, name: string, error: unknown): void {
  const message = `veneer: the server function ${name} failed`
  if (logger.error) logger.error(message, error)
  else logger.warn(`${message}: ${error instanceof Error ? error.stack : String(error)}`)
}

/**
 * The handler of the server functions of a module. It does the checks of the wire contract in
 * this order: the Origin (403), the `Veneer-Function: 1` header (403), a declared name (404), the
 * content type (415), the size (413), the body (400), the args (422), then the function (500 on
 * an error, with no detail). A form body (`application/x-www-form-urlencoded`) does not need the
 * `Veneer-Function` header, and gets a 303 without it (see `formPost`). `multipart/form-data`
 * gets 415. It converts each schema when it starts, so a schema that the subset
 * does not have throws a `ManifestError` here, not on a call.
 */
export function createFunctionHandler(options: FunctionHandlerOptions): FunctionHandler {
  const caller = functionCaller(options.functions)
  const allowed = new Set(options.allowedOrigins ?? [])
  const logger = options.logger ?? console

  /**
   * The rest of a form post, after the Origin, in the order of fixtures/form-calls.json: the size
   * (413), the form body (400), the name (404), the args (422), then the function (500). With
   * `Veneer-Function: 1` (the JavaScript path), the answer is the JSON of a call. Else it is a 303
   * to the return path, with the form cookie on a 422 or a 500 (`__Host-veneer-form` on HTTPS).
   */
  const formPost: FunctionHandler = async (request, name, context) => {
    let fields: FormFields
    try {
      const bytes = await readBody(request.body)
      if (bytes === undefined) return refuse(413, 'invalid')
      fields = parseFormBody(bytes)
    } catch {
      return refuse(400, 'invalid')
    }
    const schema = caller.args(name)
    if (schema === undefined) return refuse(404, 'not-found')
    const outcome = await caller.call({
      name,
      args: formArgs(schema, fields),
      context: async () => context?.(),
      signal: request.signal,
    })
    if ('error' in outcome) logFailure(logger, name, outcome.error)
    if (request.headers.get('veneer-function') === '1')
      return answer(outcome.status, outcome.result)
    return formRedirect(request, { name, schema, fields }, outcome.result)
  }

  /**
   * The JSON path, after the checks of the headers and the name: the body (413, 400), then the
   * call.
   */
  const jsonPost: FunctionHandler = async (request, name, context) => {
    let args: Record<string, unknown>
    try {
      const bytes = await readBody(request.body)
      if (bytes === undefined) return refuse(413, 'invalid')
      args = parseFunctionBody(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).args
    } catch {
      // Bad UTF-8, a body that is not JSON, or a body that stops before its end.
      return refuse(400, 'invalid')
    }
    // The signal of a `Request` that Hono or Next.js gives aborts when the client goes, where the
    // runtime does that. `nodeFunctionRequest` gives a `Request` with no signal: it never aborts.
    const outcome = await caller.call({
      name,
      args,
      context: async () => context?.(),
      signal: request.signal,
    })
    if ('error' in outcome) logFailure(logger, name, outcome.error)
    return answer(outcome.status, outcome.result)
  }

  const originAllowed = (request: Request): boolean => {
    const origin = request.headers.get('origin')
    return origin !== null && (origin === new URL(request.url).origin || allowed.has(origin))
  }

  /** The refusal of the headers and the name of a JSON call, before the body, or undefined. */
  const headerRefusal = (request: Request, name: string, type: string): Refusal | undefined => {
    if (type === 'multipart/form-data') return [415, 'invalid']
    if (request.headers.get('veneer-function') !== '1') return [403, 'forbidden']
    if (!caller.has(name)) return [404, 'not-found']
    if (type !== 'application/json') return [415, 'invalid']
    return undefined
  }

  return async (request, name, context) => {
    if (!originAllowed(request)) return unread(request, [403, 'forbidden'])
    const type = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
    // A form post: a plain HTML form cannot send `Veneer-Function`, so the Origin protects it.
    if (type === FORM_CONTENT_TYPE) return formPost(request, name, context)
    const refusal = headerRefusal(request, name, type)
    return refusal ? unread(request, refusal) : jsonPost(request, name, context)
  }
}

/** The 303 of a form post to its return path, with the form cookie when the call failed. */
function formRedirect(
  request: Request,
  post: { name: string; schema: FunctionObjectSchema; fields: FormFields },
  result: FunctionResult,
): Response {
  const { name, schema, fields } = post
  const back = fields.filter(([field]) => field === '_veneer_return').at(-1)?.[1]
  const headers: Record<string, string> = {
    location: returnPath(back),
    'cache-control': 'no-store',
  }
  if (!result.ok) {
    const state = { name, error: result.error, values: formValues(schema, fields) }
    const secure = new URL(request.url).protocol === 'https:'
    headers['set-cookie'] = formCookie(state, { secure })
  }
  return new Response(null, { status: 303, headers })
}

type Refusal = [status: number, kind: 'forbidden' | 'not-found' | 'invalid']

/**
 * A refusal before the body check does not read the body: it cancels it, so a large body of a
 * refused call is not kept in memory.
 */
async function unread(request: Request, [status, kind]: Refusal): Promise<Response> {
  await request.body?.cancel()
  return refuse(status, kind)
}
