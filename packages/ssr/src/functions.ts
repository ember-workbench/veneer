// The server function parts of the wire contract: the names, the manifest, the trust boundary
// of a call, the schema check and the bytes of the answer. This module imports no Node
// built-in, so `@veneer-ts/ssr/fetch` can export it. The Ruby, Python and PHP adapters do the
// same steps, and the fixtures `tests/fixtures/function-*.json` are the reference for each.
import type {
  FormState,
  FunctionCall,
  FunctionErrorKind,
  FunctionManifest,
  FunctionObjectSchema,
  FunctionResult,
  FunctionSchema,
  ManifestFunction,
} from './contract.js'
import { isPlainObject } from './island.js'

/** The path prefix of the server function endpoint of a host. Each adapter can change it. */
export const FUNCTION_PREFIX = '/_veneer/fn/'
/** The largest body of a call, in bytes. A larger body gets 413. */
export const MAX_FUNCTION_BODY_BYTES = 65_536
/** The most levels of nesting in the body of a call. The body object is level 1. */
export const MAX_FUNCTION_DEPTH = 32

const KEBAB = /^[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*$/
const SNAKE = /^[a-z][a-z0-9]*(?:_[a-z][a-z0-9]*)*$/
const CAMEL = /^[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)*$/

/** True for a name in kebab case: the form of a function name and a key on the wire. */
export const isFunctionName = (name: unknown): name is string =>
  typeof name === 'string' && KEBAB.test(name)

function mustMatch(name: string, pattern: RegExp, form: string): void {
  if (!pattern.test(name)) throw new Error(`${JSON.stringify(name)} is not a name in ${form} case`)
}

/** `post-id` to `postId`. */
export function kebabToCamel(name: string): string {
  mustMatch(name, KEBAB, 'kebab')
  return name.replace(/-([a-z])/g, (_, char: string) => char.toUpperCase())
}

/** `postId` to `post-id`. */
export function camelToKebab(name: string): string {
  mustMatch(name, CAMEL, 'camel')
  return name.replace(/[A-Z]/g, char => `-${char.toLowerCase()}`)
}

/** `post-id` to `post_id`. */
export function kebabToSnake(name: string): string {
  mustMatch(name, KEBAB, 'kebab')
  return name.replaceAll('-', '_')
}

/** `post_id` to `post-id`. */
export function snakeToKebab(name: string): string {
  mustMatch(name, SNAKE, 'snake')
  return name.replaceAll('_', '-')
}

/** A call or a body that does not keep the contract. The adapter answers 400. */
export class FunctionCallError extends Error {
  override name = 'FunctionCallError'
}

/** A manifest that does not keep the format. The message names the path. */
export class ManifestError extends Error {
  override name = 'ManifestError'
}

/** A value of a function that does not match its result schema. The adapter answers 500. */
export class FunctionResultError extends Error {
  override name = 'FunctionResultError'
}

/**
 * Reads a function call. This is the trust boundary: a host or the sidecar reads only the call
 * that this function returns. It throws a `FunctionCallError` when the value does not keep the
 * contract. It does not check the args against the schema: `checkFunctionArgs` does.
 */
export function parseFunctionCall(value: unknown): FunctionCall {
  if (!isPlainObject(value)) throw new FunctionCallError('a function call must be an object')
  for (const key of Object.keys(value))
    if (!['name', 'args', 'headers'].includes(key))
      throw new FunctionCallError(`a function call has no key "${key}"`)
  const { name, args, headers = {} } = value
  if (!isFunctionName(name))
    throw new FunctionCallError('name must be in kebab case, for example "create-comment"')
  if (!isPlainObject(args)) throw new FunctionCallError('args must be an object')
  if (!isPlainObject(headers)) throw new FunctionCallError('headers must be an object')
  return { name, args, headers: lowerHeaders(headers) }
}

/** The headers of a call with the names in lower case. Each value must be a string. */
function lowerHeaders(headers: Record<string, unknown>): Record<string, string> {
  const lower: Record<string, string> = {}
  for (const [header, text] of Object.entries(headers)) {
    if (typeof text !== 'string')
      throw new FunctionCallError(`headers: the value of "${header}" must be a string`)
    lower[header.toLowerCase()] = text
  }
  return lower
}

/** The count of levels of a JSON value. It uses a stack, not recursion. */
function depthOver(value: unknown, limit: number): boolean {
  const stack: [unknown, number][] = [[value, 1]]
  while (stack.length > 0) {
    const [item, level] = stack.pop()!
    if (typeof item !== 'object' || item === null) continue
    if (level > limit) return true
    for (const child of Object.values(item)) stack.push([child, level + 1])
  }
  return false
}

/**
 * Reads the text of a call body: JSON, `MAX_FUNCTION_DEPTH` levels or fewer, an object with
 * only the key `args`, and `args` an object. It throws a `FunctionCallError` (400) otherwise.
 * The adapter checks the size (413) before it reads the body.
 */
export function parseFunctionBody(text: string): { args: Record<string, unknown> } {
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new FunctionCallError('the body is not JSON')
  }
  if (depthOver(body, MAX_FUNCTION_DEPTH))
    throw new FunctionCallError(`the body has more than ${MAX_FUNCTION_DEPTH} levels`)
  if (!isPlainObject(body) || Object.keys(body).join() !== 'args' || !isPlainObject(body['args']))
    throw new FunctionCallError('the body must be {"args": {…}}')
  return { args: body['args'] }
}

/** A call that a host sends to `POST /function` of the sidecar. */
export interface ForwardedCall {
  name: string
  args: Record<string, unknown>
  context: Record<string, unknown>
}

/**
 * Reads the JSON body of `POST /function` of the sidecar: an object with only the keys `name`
 * (a string), `args` (an object) and `context` (an object). The args have the depth limit of a
 * call body. It throws a `FunctionCallError` (400) otherwise. It does not check the name: the
 * sidecar answers 404 for a name that it does not have.
 */
export function parseForwardedCall(body: unknown): ForwardedCall {
  if (
    !isPlainObject(body) ||
    Object.keys(body).sort().join() !== 'args,context,name' ||
    typeof body['name'] !== 'string' ||
    !isPlainObject(body['args']) ||
    !isPlainObject(body['context'])
  )
    throw new FunctionCallError(
      'the body must be an object with the keys name (a string), args (an object) and context (an object)',
    )
  // `{"args": …}` of the call body is one level, so the args can have one level less.
  if (depthOver(body['args'], MAX_FUNCTION_DEPTH - 1))
    throw new FunctionCallError(`the args have more than ${MAX_FUNCTION_DEPTH - 1} levels`)
  return { name: body['name'], args: body['args'], context: body['context'] }
}

// ---------- the schema subset ----------

type TypeName = 'string' | 'integer' | 'number' | 'boolean' | 'null' | 'array' | 'object'
const TYPE_NAMES: TypeName[] = ['string', 'integer', 'number', 'boolean', 'null', 'array', 'object']
const KEYS: Record<TypeName, string[]> = {
  string: ['minLength', 'maxLength'],
  integer: ['minimum', 'maximum'],
  number: ['minimum', 'maximum'],
  boolean: [],
  null: [],
  array: ['items', 'minItems', 'maxItems'],
  object: ['properties', 'required', 'additionalProperties'],
}
const COUNTS = ['minLength', 'maxLength', 'minItems', 'maxItems']

/** The type name of a schema and whether it can be null. `undefined` for an enum. */
function typeOf(schema: FunctionSchema): { name: TypeName; nullable: boolean } | undefined {
  if ('enum' in schema) return undefined
  const type = schema.type
  return Array.isArray(type) ? { name: type[0], nullable: true } : { name: type, nullable: false }
}

const isCount = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0

function schemaFail(path: string, message: string): never {
  throw new ManifestError(`${path}: ${message}`)
}

function readEnum(value: Record<string, unknown>, path: string): FunctionSchema {
  for (const key of Object.keys(value))
    if (key !== 'enum') schemaFail(path, `an enum has no key "${key}"`)
  const values = value['enum']
  if (!Array.isArray(values) || values.length === 0)
    return schemaFail(path, 'enum must be a list of values')
  for (const item of values)
    if (typeof item !== 'string' && !Number.isSafeInteger(item))
      schemaFail(path, 'each enum value must be a string or an integer')
  if (new Set(values).size !== values.length) schemaFail(path, 'enum has a value two times')
  return { enum: values as (string | number)[] }
}

/** The type name of a schema that has a `type`: a name, or `[<name>, "null"]`. */
function readTypeName(value: Record<string, unknown>, path: string): TypeName {
  const type = value['type']
  const pair = Array.isArray(type) && type.length === 2 && type[1] === 'null' && type[0] !== 'null'
  const name = pair ? type[0] : type
  if (!TYPE_NAMES.includes(name as TypeName))
    return schemaFail(path, `type must be one of ${TYPE_NAMES.join(', ')}, or [<type>, "null"]`)
  return name as TypeName
}

const BOUNDS = ['minimum', 'maximum']
const ORDERS = [
  ['minLength', 'maxLength'],
  ['minimum', 'maximum'],
  ['minItems', 'maxItems'],
] as const

/** Checks the keys of a typed schema, the counts and bounds, and the order of each pair. */
function checkLimitKeys(value: Record<string, unknown>, typeName: TypeName, path: string): void {
  for (const key of Object.keys(value))
    if (key !== 'type' && !KEYS[typeName].includes(key))
      schemaFail(path, `a schema of type ${typeName} has no key "${key}"`)
  checkLimitValues(value, path)
  for (const [low, high] of ORDERS)
    if (low in value && high in value && (value[low] as number) > (value[high] as number))
      schemaFail(path, `${low} must not be more than ${high}`)
}

/** Checks that each count is a whole number of 0 or more, and each bound is a number. */
function checkLimitValues(value: Record<string, unknown>, path: string): void {
  for (const key of COUNTS)
    if (key in value && !isCount(value[key]))
      schemaFail(path, `${key} must be an integer of 0 or more`)
  for (const key of BOUNDS)
    if (key in value && !(typeof value[key] === 'number' && Number.isFinite(value[key])))
      schemaFail(path, `${key} must be a number`)
}

function readProperties(
  properties: Record<string, unknown>,
  path: string,
): Record<string, FunctionSchema> {
  const read: Record<string, FunctionSchema> = {}
  for (const [key, child] of Object.entries(properties)) {
    if (!isFunctionName(key)) schemaFail(path, `property "${key}" must be in kebab case`)
    read[key] = readSchema(child, `${path}.properties.${key}`)
  }
  return read
}

function readObjectSchema(value: Record<string, unknown>, path: string): FunctionSchema {
  if (value['additionalProperties'] !== false)
    schemaFail(path, 'additionalProperties must be false')
  const properties = value['properties']
  if (!isPlainObject(properties)) return schemaFail(path, 'properties must be an object')
  const required = value['required']
  if (!Array.isArray(required)) return schemaFail(path, 'required must be a list')
  const read = readProperties(properties, path)
  checkRequired(required, read, path)
  return { ...value, properties: read, required } as FunctionSchema
}

/** Checks that each name of `required` is a property, and that no name is there two times. */
function checkRequired(required: unknown[], read: Record<string, unknown>, path: string): void {
  for (const key of required)
    if (typeof key !== 'string' || !(key in read))
      schemaFail(path, `required has "${key}", not a property`)
  if (new Set(required).size !== required.length) schemaFail(path, 'required has a key two times')
}

/** Checks that `value` is a schema of the subset. It throws a `ManifestError` with the path. */
function readSchema(value: unknown, path: string): FunctionSchema {
  if (!isPlainObject(value)) return schemaFail(path, 'a schema must be an object')
  if ('enum' in value) return readEnum(value, path)
  if (!('type' in value)) {
    const key = Object.keys(value)[0]
    return schemaFail(
      path,
      key === undefined ? 'a schema must have a type or an enum' : `a schema has no key "${key}"`,
    )
  }
  const typeName = readTypeName(value, path)
  checkLimitKeys(value, typeName, path)
  if (typeName === 'array') {
    if (!('items' in value)) schemaFail(path, 'an array schema must have items')
    return { ...value, items: readSchema(value['items'], `${path}.items`) } as FunctionSchema
  }
  if (typeName === 'object') return readObjectSchema(value, path)
  return { ...value } as FunctionSchema
}

/**
 * Reads a manifest and checks that each schema is in the subset. It throws a `ManifestError`
 * that names the path, for example `create-comment.args.properties.body: …`.
 */
export function parseManifest(value: unknown): FunctionManifest {
  if (!isPlainObject(value)) throw new ManifestError('a manifest must be an object')
  for (const key of Object.keys(value))
    if (key !== 'version' && key !== 'functions')
      throw new ManifestError(`a manifest has no key "${key}"`)
  if (value['version'] !== 1) throw new ManifestError('version must be 1')
  const list = value['functions']
  if (!Array.isArray(list)) throw new ManifestError('functions must be a list')
  const seen = new Set<string>()
  const functions = list.map((entry: unknown, index) => readManifestEntry(entry, index, seen))
  return { version: 1, functions }
}

/** Reads one function of a manifest. `seen` has the names that were read before. */
function readManifestEntry(entry: unknown, index: number, seen: Set<string>): ManifestFunction {
  if (!isPlainObject(entry)) throw new ManifestError(`functions.${index} must be an object`)
  const { name, runtime } = entry
  if (!isFunctionName(name))
    throw new ManifestError(`functions.${index}: name must be in kebab case`)
  for (const key of Object.keys(entry))
    if (!['name', 'runtime', 'args', 'result'].includes(key))
      throw new ManifestError(`${name}: a function has no key "${key}"`)
  if (seen.has(name)) throw new ManifestError(`two functions have the name ${name}`)
  seen.add(name)
  if (runtime !== 'host' && runtime !== 'js')
    throw new ManifestError(`${name}: runtime must be "host" or "js"`)
  const args = readArgsSchema(entry['args'], name)
  return { name, runtime, args, result: readSchema(entry['result'], `${name}.result`) }
}

/** The args schema of a function: an object schema that cannot be null. */
function readArgsSchema(value: unknown, name: string): ManifestFunction['args'] {
  const args = readSchema(value, `${name}.args`)
  if (!('type' in args) || args.type !== 'object')
    throw new ManifestError(`${name}.args: args must be an object schema that cannot be null`)
  return args as ManifestFunction['args']
}

/** A copy of a schema with the keys of each object in sorted order, and `required` sorted. */
function canonical(value: unknown, key = ''): unknown {
  if (Array.isArray(value))
    return key === 'required' ? [...(value as string[])].sort() : value.map(item => canonical(item))
  if (!isPlainObject(value)) return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map(name => [name, canonical(value[name], name)]),
  )
}

/**
 * The bytes of a manifest file: the keys of each object in sorted order, `required` sorted, the
 * functions in the order of their names, two spaces for each level and a newline at the end.
 * Each host command writes the same bytes for the same functions.
 */
export function manifestJson(manifest: FunctionManifest): string {
  const functions = [...manifest.functions].sort((a, b) => (a.name < b.name ? -1 : 1))
  return `${JSON.stringify(canonical({ ...manifest, functions }), null, 2)}\n`
}

// ---------- the schema check ----------

const NOUNS: Record<TypeName, string> = {
  string: 'a string',
  integer: 'an integer',
  number: 'a number',
  boolean: 'true or false',
  null: 'null',
  array: 'a list',
  object: 'an object',
}
const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

function hasType(name: TypeName, value: unknown): boolean {
  switch (name) {
    case 'string':
      return typeof value === 'string'
    case 'integer':
      return Number.isSafeInteger(value)
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    case 'array':
      return Array.isArray(value)
    case 'object':
      return isPlainObject(value)
  }
}

/** The number of a limit key of a schema (`minLength`, `maximum`), or undefined. */
function limit(schema: FunctionSchema, key: string): number | undefined {
  const value: unknown = Reflect.get(schema, key)
  return typeof value === 'number' ? value : undefined
}

const SIZED = {
  string: { noun: 'character', low: 'minLength', high: 'maxLength' },
  array: { noun: 'item', low: 'minItems', high: 'maxItems' },
}

/** The message of an enum value that is not in the list, or undefined. */
function enumError(schema: FunctionSchema, value: unknown): string | undefined {
  const values = (schema as { enum: (string | number)[] }).enum
  return values.includes(value as string | number)
    ? undefined
    : `must be one of ${values.map(item => JSON.stringify(item)).join(', ')}`
}

/** The message of a string or a list that is too short or too long, or undefined. */
function sizeError(schema: FunctionSchema, name: TypeName, value: unknown): string | undefined {
  if (name !== 'string' && name !== 'array') return undefined
  const { noun, low, high } = SIZED[name]
  const size = name === 'string' ? [...(value as string)].length : (value as unknown[]).length
  const min = limit(schema, low)
  const max = limit(schema, high)
  if (min !== undefined && size < min) return `must have ${count(min, noun)} or more`
  if (max !== undefined && size > max) return `must have ${count(max, noun)} or fewer`
  return undefined
}

/** The message of a number that is under its minimum or over its maximum, or undefined. */
function rangeError(schema: FunctionSchema, name: TypeName, value: unknown): string | undefined {
  if (name !== 'integer' && name !== 'number') return undefined
  const minimum = limit(schema, 'minimum')
  const maximum = limit(schema, 'maximum')
  if (minimum !== undefined && (value as number) < minimum)
    return `must be ${JSON.stringify(minimum)} or more`
  if (maximum !== undefined && (value as number) > maximum)
    return `must be ${JSON.stringify(maximum)} or less`
  return undefined
}

/** The first message for a value, or undefined. It does not look into the children. */
function ownError(schema: FunctionSchema, value: unknown): string | undefined {
  const type = typeOf(schema)
  if (type === undefined) return enumError(schema, value)
  if (type.nullable && value === null) return undefined
  if (!hasType(type.name, value))
    return `must be ${NOUNS[type.name]}${type.nullable ? ' or null' : ''}`
  return sizeError(schema, type.name, value) ?? rangeError(schema, type.name, value)
}

const join = (path: string, key: string | number): string => (path ? `${path}.${key}` : `${key}`)

/**
 * Checks `value` against `schema`, adds a message for each bad field to `fields`, and returns a
 * new value. The order of the fields: the properties of an object in sorted order (depth
 * first), then the keys that the schema does not declare, in the order of the value. A value
 * that fails its own check gets one message, and its children are not checked.
 */
function check(schema: FunctionSchema, value: unknown, at: Place): unknown {
  const message = ownError(schema, value)
  if (message !== undefined) {
    at.fields.set(at.path, [message])
    return undefined
  }
  if (value === null || !('type' in schema)) return value
  if (Array.isArray(value) && 'items' in schema)
    return value.map((item, index) => check(schema.items, item, at.child(index)))
  if ('properties' in schema) return checkProperties(schema, value as Record<string, unknown>, at)
  return value
}

/** Where a value is: its path, the messages of the check, and the place of a child. */
interface Place {
  path: string
  fields: Map<string, string[]>
  child(key: string | number): Place
}

const placeAt = (path: string, fields: Map<string, string[]>): Place => ({
  path,
  fields,
  child: key => placeAt(join(path, key), fields),
})

/** The checked copy of an object: the declared properties in sorted order, then the rest. */
function checkProperties(
  schema: FunctionObjectSchema,
  object: Record<string, unknown>,
  at: Place,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(schema.properties).sort()) {
    if (Object.hasOwn(object, key))
      out[key] = check(schema.properties[key]!, object[key], at.child(key))
    else if (schema.required.includes(key)) at.fields.set(join(at.path, key), ['is required'])
  }
  for (const key of Object.keys(object))
    if (!Object.hasOwn(schema.properties, key))
      at.fields.set(join(at.path, key), ['is not allowed'])
  return out
}

/**
 * Checks the args of a call against the args schema of the function. It returns a new object
 * with only the declared keys, or the messages for each bad field (the adapter answers 422).
 */
export function checkFunctionArgs(
  schema: FunctionObjectSchema,
  args: Record<string, unknown>,
): { ok: true; value: Record<string, unknown> } | { ok: false; fields: Record<string, string[]> } {
  // A Map, then `Object.fromEntries`: a key such as `__proto__` becomes a key of the object, and
  // does not set its prototype.
  const fields = new Map<string, string[]>()
  const value = check(schema, args, placeAt('', fields))
  return fields.size > 0
    ? { ok: false, fields: Object.fromEntries(fields) }
    : { ok: true, value: value as Record<string, unknown> }
}

/**
 * True when `object` has the key `key`: an own key, or a getter of a class (an ORM model). A key
 * of `Object.prototype`, such as `constructor`, is not a key of the value.
 */
function hasKey(object: object, key: string): boolean {
  if (Object.hasOwn(object, key)) return true
  return key in object && !(key in Object.prototype)
}

/** The name of a key in the value (`read`) and its name in the copy (`write`). */
interface KeyNames {
  read: (key: string) => string
  write: (key: string) => string
}

/**
 * Copies a value and gives each declared key of each object a new name. `read` gives the name
 * of a key in `value`, and `write` the name in the copy. A key that the schema does not declare
 * is not copied. A value that does not have the form of the schema is copied as it is.
 */
function walk(schema: FunctionSchema, value: unknown, names: KeyNames): unknown {
  const { read, write } = names
  if (Array.isArray(value))
    return 'items' in schema ? value.map(item => walk(schema.items, item, names)) : value
  if (typeof value !== 'object' || value === null || !('properties' in schema)) return value
  const object = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(schema.properties)) {
    const from = read(key)
    if (hasKey(object, from) && object[from] !== undefined)
      out[write(key)] = walk(schema.properties[key]!, object[from], names)
  }
  return out
}

/** The checked args with the key names of the host, for example `postId` or `post_id`. */
export function renameKeys(
  schema: FunctionSchema,
  value: unknown,
  hostName: (kebab: string) => string,
): unknown {
  return walk(schema, value, { read: key => key, write: hostName })
}

/**
 * The value that a function returned, as the wire sends it: the keys in kebab case, only the
 * keys that the result schema declares, in the order of the schema. It throws a
 * `FunctionResultError` when the value does not match the schema (the adapter answers 500).
 */
export function shapeResult(
  schema: FunctionSchema,
  value: unknown,
  hostName: (kebab: string) => string,
): unknown {
  const fields = new Map<string, string[]>()
  const shaped = check(
    schema,
    walk(schema, value ?? null, { read: hostName, write: key => key }),
    placeAt('', fields),
  )
  if (fields.size > 0)
    throw new FunctionResultError(
      `the value does not match the result schema: ${[...fields.keys()].join(', ')}`,
    )
  return shaped
}

/** The bytes of an answer, with the keys in the order of the contract. */
export function functionResultJson(result: FunctionResult): string {
  if (result.ok)
    return JSON.stringify({ ok: true, value: result.value ?? null, refresh: result.refresh })
  const { kind, fields } = result.error
  return JSON.stringify({ ok: false, error: fields ? { kind, fields } : { kind } })
}

// ---------- the form post ----------
//
// A server form posts `application/x-www-form-urlencoded` to the same endpoint. The host makes
// the args from the fields with the args schema (`formArgs`), and then does the schema check. On
// a 422 or a 500 with no `Veneer-Function: 1`, it answers 303 to `returnPath` with the
// form cookie (`formCookie`: `veneer-form`, or `__Host-veneer-form` on HTTPS). The next render
// reads the cookie (`readFormCookie`).
// The fixture `tests/fixtures/form-calls.json` is the reference for each host.

/** The content type of a form post. A parameter, such as `charset=UTF-8`, is permitted. */
export const FORM_CONTENT_TYPE = 'application/x-www-form-urlencoded'
/** The name of the cookie of a failed form post on HTTP. */
export const FORM_COOKIE = 'veneer-form'
/**
 * The name of the cookie of a failed form post on HTTPS. A `__Host-` cookie must be `Secure`,
 * have `Path=/` and have no `Domain`, so a subdomain cannot set it.
 */
export const FORM_COOKIE_SECURE = '__Host-veneer-form'
/** The Set-Cookie value that deletes the `veneer-form` cookie (HTTP). */
export const FORM_COOKIE_DELETE = `${FORM_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly`
/** The Set-Cookie value that deletes the `__Host-veneer-form` cookie (HTTPS). */
export const FORM_COOKIE_DELETE_SECURE = `${FORM_COOKIE_SECURE}=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly; Secure`

/** The name of the form cookie for the scheme of the request. */
export const formCookieName = (options: { secure: boolean }): string =>
  options.secure ? FORM_COOKIE_SECURE : FORM_COOKIE
/** The most bytes of the JSON of the cookie with the values. Above it, the values are left out. */
export const MAX_FORM_COOKIE_JSON_BYTES = 3000

/** The fields of a form, in their order: `[name, text]`. */
export type FormFields = [string, string][]

/**
 * Reads a form body: UTF-8, then the steps of https://url.spec.whatwg.org/#urlencoded-parsing
 * (split at `&`, skip an empty part, split at the first `=`, `+` is a space, then the percent
 * escapes). It keeps the order of the fields. It throws a `FunctionCallError` (400) on bad UTF-8,
 * also after the escapes, and on a `%` that is not an escape (WHATWG keeps it as text).
 */
export function parseFormBody(body: Uint8Array | string): FormFields {
  let text = body as string
  try {
    if (typeof body !== 'string') text = new TextDecoder('utf-8', { fatal: true }).decode(body)
    return text
      .split('&')
      .filter(part => part !== '')
      .map(part => {
        const at = part.includes('=') ? part.indexOf('=') : part.length
        // decodeURIComponent throws a URIError on a bad escape and on bad UTF-8.
        const decode = (raw: string) => decodeURIComponent(raw.replaceAll('+', ' '))
        return [decode(part.slice(0, at)), decode(part.slice(at + 1))]
      })
  } catch {
    throw new FunctionCallError('the body is not a form in UTF-8')
  }
}

/** Sets a key with no setter, so the name `__proto__` is a key and not the prototype. */
function define<T>(object: Record<string, unknown>, key: string, value: T): T {
  Object.defineProperty(object, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
  return value
}

/** True for a field that the host drops: a `_veneer_` field or the CSRF field of the host. */
const dropped = (name: string, csrfField: string | undefined): boolean =>
  name.startsWith('_veneer_') || name === csrfField

/**
 * The schema of a field name: a kebab key path with a dot for each nested object (`author.name`).
 * Each part must be a declared property of an object. `undefined` for an unknown name.
 */
function fieldSchema(
  schema: FunctionObjectSchema,
  name: string,
): { keys: string[]; leaf: FunctionSchema; optional: boolean } | undefined {
  const keys = name.split('.')
  let node: FunctionSchema = schema
  let optional = false
  for (const key of keys) {
    if (!('properties' in node) || !Object.hasOwn(node.properties, key)) return undefined
    optional = !node.required.includes(key)
    node = node.properties[key]!
  }
  return { keys, leaf: node, optional }
}

const INTEGER = /^-?(0|[1-9][0-9]*)$/
/** The most characters of an integer text that converts (with the sign). It stays text above. */
const MAX_INTEGER_TEXT = 17
const NUMBER = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/

const TEXT_VALUES: Partial<Record<TypeName, (text: string) => unknown>> = {
  integer: text => (text.length <= MAX_INTEGER_TEXT && INTEGER.test(text) ? Number(text) : text),
  number: text => (NUMBER.test(text) ? Number(text) : text),
  boolean: text => (text === 'true' || text === 'on' ? true : text === 'false' ? false : text),
}

/** The value of the text of one field for its schema. A text that does not convert stays text. */
function fromText(schema: FunctionSchema, text: string): unknown {
  if ('enum' in schema)
    return schema.enum.find(item => typeof item === 'number' && String(item) === text) ?? text
  const type = typeOf(schema)!
  if (text === '' && (type.nullable || type.name === 'null')) return null
  return TEXT_VALUES[type.name]?.(text) ?? text
}

/** Gives `false` to each boolean key that is not there, in each object of the form. */
function uncheckedBoxes(schema: FunctionSchema, value: unknown): void {
  if (!('properties' in schema) || !isPlainObject(value)) return
  for (const [key, child] of Object.entries(schema.properties)) {
    if (!Object.hasOwn(value, key)) {
      if (typeOf(child)?.name === 'boolean') value[key] = false
    } else uncheckedBoxes(child, value[key])
  }
}

/** The object of the last key of a declared path, made when it is not there. */
function parentOf(
  args: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> | undefined {
  let object = args
  for (const key of keys.slice(0, -1)) {
    const next = (object[key] ??= {})
    if (!isPlainObject(next)) return undefined
    object = next
  }
  return object
}

/**
 * The args of a form post, for the schema check (`checkFunctionArgs`). It drops the `_veneer_`
 * fields and the CSRF field of the host (`csrfField`). For each other field:
 * - A name is a kebab key path (`post-id`, `author.name`). An unknown name is a key of the args
 *   with its full name and its last text, so the check says "is not allowed".
 * - A list of the schema gets each text of its repeated fields, in order. Each other key gets the
 *   last text of its field.
 * - `integer` and `number`: the number of a text in the JSON form, else the text. An integer text
 *   of more than 17 characters stays text. `boolean`:
 *   `true` or `on` is true, `false` is false. An integer value of an enum: the integer.
 * - An empty text of a nullable type is null. An empty text of an optional key gives no key.
 * - A boolean key that is not in the form is false (an unchecked box), in each object that the
 *   form has.
 */
export function formArgs(
  schema: FunctionObjectSchema,
  fields: FormFields,
  csrfField?: string,
): Record<string, unknown> {
  const args: Record<string, unknown> = {}
  for (const entry of groupTexts(fields, csrfField)) setField(schema, args, entry)
  uncheckedBoxes(schema, args)
  return args
}

/** The texts of each field name, in order, with no dropped field. */
function groupTexts(fields: FormFields, csrfField: string | undefined): Map<string, string[]> {
  const texts = new Map<string, string[]>()
  for (const [name, text] of fields) {
    if (dropped(name, csrfField)) continue
    const list = texts.get(name)
    if (list) list.push(text)
    else texts.set(name, [text])
  }
  return texts
}

/** Sets the value of one field name in `args`, from its texts and its place in the schema. */
function setField(
  schema: FunctionObjectSchema,
  args: Record<string, unknown>,
  [name, all]: [string, string[]],
): void {
  const found = fieldSchema(schema, name)
  const object = found && parentOf(args, found.keys)
  const key = found?.keys.at(-1)
  // An unknown name, a path through a text (`author=x&author.name=y`), or a key that an earlier
  // field set.
  if (!found || object === undefined || Object.hasOwn(object, key!)) {
    define(args, name, all.at(-1))
    return
  }
  assignField({ object, key: key! }, found, all)
}

/** Sets the value of a known field: a list for a list of the schema, else the last text. */
function assignField(
  slot: { object: Record<string, unknown>; key: string },
  { leaf, optional }: { leaf: FunctionSchema; optional: boolean },
  all: string[],
): void {
  const { object, key } = slot
  if ('items' in leaf) {
    object[key] = all.map(text => fromText(leaf.items, text))
    return
  }
  const text = all.at(-1)!
  const value = fromText(leaf, text)
  if (text === '' && value !== null && optional) return
  object[key] = value
}

/** A password field: the last dot-separated part of its name matches `(^|-)password(-|$)`. */
const PASSWORD = /(^|-)password(-|$)/
const isPassword = (name: string): boolean => PASSWORD.test(name.slice(name.lastIndexOf('.') + 1))

/**
 * The texts of a form post for the `values` of the cookie, by field name: a list of texts for a
 * list of the schema, else the last text. It drops the `_veneer_` fields, the CSRF field and each
 * password field (`password`, `current-password`, `user.password`; not `passwords`), so the
 * cookie never holds a password. The args of the function keep them.
 */
export function formValues(
  schema: FunctionObjectSchema,
  fields: FormFields,
  csrfField?: string,
): Record<string, string | string[]> {
  const values: Record<string, string | string[]> = {}
  for (const field of fields) {
    if (dropped(field[0], csrfField) || isPassword(field[0])) continue
    addValue(values, field, fieldSchema(schema, field[0])?.leaf)
  }
  return values
}

/** Adds one text to the values: a list for a list of the schema, else the last text. */
function addValue(
  values: Record<string, string | string[]>,
  [name, text]: [string, string],
  leaf: FunctionSchema | undefined,
): void {
  if (leaf === undefined || !('items' in leaf)) {
    define(values, name, text)
    return
  }
  const list = values[name]
  if (Array.isArray(list)) list.push(text)
  else values[name] = [text]
}

/** A path on this site in printable ASCII: one `/`, not `//` or `/\`. */
const RETURN_PATH = /^\/(?![/\\])[\x21-\x7e]*$/

/**
 * The URL of the 303 of a form post, from the `_veneer_return` field: a path on this site, in
 * printable ASCII (`/` then not `/` or `\`, no space, no control character), else `/`.
 */
export function returnPath(text: string | undefined): string {
  return text !== undefined && RETURN_PATH.test(text) ? text : '/'
}

const KINDS: readonly FunctionErrorKind[] = ['invalid', 'forbidden', 'not-found', 'failed']
const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string')

/**
 * Reads a form state: an object with only `name` (kebab case), `error` (`kind` of the contract,
 * and `fields` for `invalid` only: lists of texts) and the optional `values` (texts, or lists of
 * texts). It throws a `FunctionCallError` otherwise. The render request and the cookie use it.
 */
export function parseFormState(value: unknown): FormState {
  if (!isPlainObject(value)) return stateFail('a form state must be an object')
  for (const key of Object.keys(value))
    if (!['name', 'error', 'values'].includes(key)) stateFail(`a form state has no key "${key}"`)
  const { name, error, values } = value
  if (!isFunctionName(name)) stateFail('name must be in kebab case')
  const read = readFormError(error)
  if ('values' in value && !isFormValues(values))
    stateFail('values must be texts or lists of texts')
  return {
    name: name as string,
    error: read,
    ...('values' in value ? { values: values as Record<string, string | string[]> } : {}),
  }
}

function stateFail(message: string): never {
  throw new FunctionCallError(message)
}

const isFormValues = (values: unknown): boolean =>
  isPlainObject(values) &&
  Object.values(values).every(item => typeof item === 'string' || isTexts(item))

/** The `error` of a form state: the kind and, for `invalid` only, the lists of texts. */
function readFormError(error: unknown): FormState['error'] {
  if (!isPlainObject(error) || !KINDS.includes(error['kind'] as FunctionErrorKind))
    return stateFail(`error must have a kind: ${KINDS.join(', ')}`)
  for (const key of Object.keys(error))
    if (key !== 'kind' && key !== 'fields') stateFail(`an error has no key "${key}"`)
  const kind = error['kind'] as FunctionErrorKind
  if (!('fields' in error)) return { kind }
  const fields = error['fields']
  return { kind, fields: errorFields(kind, fields) }
}

/** The `fields` of an error: lists of texts, for the kind `invalid` only. */
function errorFields(kind: FunctionErrorKind, fields: unknown): Record<string, string[]> {
  if (kind !== 'invalid' || !isPlainObject(fields) || !Object.values(fields).every(isTexts))
    return stateFail('error.fields must be lists of texts, for the kind invalid only')
  return fields as Record<string, string[]>
}

/** The bytes in base64url with no padding (RFC 4648, section 5). `btoa`: no Node built-in. */
function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

/**
 * The Set-Cookie value of a failed form post: the JSON of the state (keys in the order `name`,
 * `error`, `values`) in base64url with no padding, `Path=/; Max-Age=60; SameSite=Lax; HttpOnly`.
 * On HTTPS, the name is `__Host-veneer-form` and the cookie has `Secure`. When the JSON has more
 * than 3000 UTF-8 bytes, it leaves out `values`.
 */
export function formCookie(state: FormState, options: { secure: boolean }): string {
  const { kind, fields } = state.error
  const error = fields ? { kind, fields } : { kind }
  let json = new TextEncoder().encode(
    JSON.stringify({ name: state.name, error, values: state.values }),
  )
  if (json.byteLength > MAX_FORM_COOKIE_JSON_BYTES)
    json = new TextEncoder().encode(JSON.stringify({ name: state.name, error }))
  const secure = options.secure ? '; Secure' : ''
  return `${formCookieName(options)}=${base64Url(json)}; Path=/; Max-Age=60; SameSite=Lax; HttpOnly${secure}`
}

/**
 * The form state of the first form cookie of a Cookie header, or `undefined` when there is none or
 * its value is bad. On HTTP it reads `veneer-form` only, and on HTTPS `__Host-veneer-form` only. The cookie comes from the client, so it checks the value as
 * strictly as `parseRenderRequest`: base64url with no padding, UTF-8, JSON, `parseFormState`.
 */
export function readFormCookie(
  header: string | null | undefined,
  options: { secure: boolean },
): FormState | undefined {
  const name = formCookieName(options)
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=')
    if (at < 0 || part.slice(0, at).trim() !== name) continue
    const value = part.slice(at + 1).trim()
    if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return undefined
    try {
      const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'))
      const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
      return parseFormState(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
    } catch {
      return undefined
    }
  }
  return undefined
}
