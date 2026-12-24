import { escapeItem, isListCodec, type Codec, type Param } from './codecs.js'

/** The params of a definition: a codec (no default) or a param with a default, for each key. */
export type QueryParamShape = Record<string, Codec<unknown> | Param<unknown>>

/** The value of one param: `T` with a default, `T | undefined` with no default. */
export type QueryParamValue<P> =
  P extends Param<infer T> ? T : P extends Codec<infer T> ? T | undefined : never

/** The typed values of a definition, from the shape that `defineQueryParams` got. */
export type ValuesOf<S extends QueryParamShape> = {
  -readonly [K in keyof S]: QueryParamValue<S[K]>
}

/** The typed values of a definition: `QueryParamValues<typeof searchParams>`. */
export type QueryParamValues<D> = D extends QueryParamsDefinition<infer S> ? ValuesOf<S> : never

/** The query params of a route, with a codec and an optional default for each key. */
export interface QueryParamsDefinition<S extends QueryParamShape> {
  /** The keys, in the order of the definition. Each key is the name in the URL. */
  readonly keys: readonly (keyof S & string)[]
  /**
   * Reads the raw values: the `params` of a model hook, `transition.to.queryParams`, or
   * `router.currentRoute.queryParams`. When the URL has no value or a bad value for a key, the
   * value is the default. It ignores the keys that the definition does not have. It does not
   * throw.
   */
  parse(raw: Readonly<Record<string, unknown>>): ValuesOf<S>
  /**
   * Writes the values as strings for the URL. It omits each value that is `undefined` or equal
   * to its default (lists, dates and JSON values by their contents).
   */
  serialize(values: Partial<ValuesOf<S>>): Record<string, string>
  /**
   * The `queryParams` for `router.transitionTo`, `replaceWith` and `urlFor`: each key, as a
   * string, or `undefined` for a default. With `undefined`, Ember removes the key from the URL
   * and does not bring back its last ("sticky") value.
   */
  toRouter(values: Partial<ValuesOf<S>>): Record<string, string | undefined>
}

interface NormalParam {
  codec: Codec<unknown>
  defaultValue: unknown
}

const isParam = (param: Codec<unknown> | Param<unknown>): param is Param<unknown> =>
  'codec' in param

/**
 * The text of one raw value. The Ember router gives a string, an array of strings for
 * `?key[]=a&key[]=b`, or (with a default on a controller) a number or a boolean.
 */
function textOf(codec: Codec<unknown>, raw: unknown): string | undefined {
  if (typeof raw === 'string') return raw
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw)
  if (Array.isArray(raw) && isListCodec(codec) && raw.every(item => typeof item === 'string'))
    return raw.map(escapeItem).join(',')
  return undefined
}

/** Reads one raw value. Gives `undefined` for a bad value. */
function read(codec: Codec<unknown>, raw: unknown): unknown {
  const text = textOf(codec, raw)
  if (text === undefined) return undefined
  try {
    return codec.parse(text)
  } catch {
    // A custom codec can throw. User input must not stop the app: use the default.
    return undefined
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

/** Equal by contents: dates by time, arrays and plain objects item by item. */
function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a instanceof Date && b instanceof Date) return Object.is(a.getTime(), b.getTime())
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item, index) => equal(item, b[index]))
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a)
    return (
      keys.length === Object.keys(b).length &&
      keys.every(key => Object.hasOwn(b, key) && equal(a[key], b[key]))
    )
  }
  return false
}

const isCloneable = (value: unknown): boolean =>
  value instanceof Date || value instanceof Map || value instanceof Set

/**
 * A copy of a default, so that a change to one value does not change the default. It copies
 * arrays, plain objects, dates, maps and sets. A different object, such as an instance of a
 * class, stays the same object: a structured clone has no methods and can throw.
 */
function copy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copy)
  if (isPlainObject(value))
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]))
  return isCloneable(value) ? structuredClone(value) : value
}

/**
 * Defines the query params of a route. Each key is the name in the URL. Give a codec for a param
 * with no default (its value is `T | undefined`), or `codec.default(value)` for a param with a
 * default (its value is `T`).
 *
 * ```ts
 * export const searchParams = defineQueryParams({
 *   q: string,
 *   page: integer.default(1),
 *   sort: oneOf(['new', 'old']).default('new'),
 * })
 * type Search = QueryParamValues<typeof searchParams>
 * ```
 */
export function defineQueryParams<S extends QueryParamShape>(shape: S): QueryParamsDefinition<S> {
  const keys = Object.keys(shape) as (keyof S & string)[]
  const entries = keys.map((key): [string, NormalParam] => {
    const param = shape[key]
    return [key, isParam(param) ? param : { codec: param, defaultValue: undefined }]
  })

  const serialize = (values: Partial<ValuesOf<S>>): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const [key, { codec, defaultValue }] of entries) {
      const value: unknown = Object.hasOwn(values, key)
        ? (values as Record<string, unknown>)[key]
        : undefined
      if (value === undefined || equal(value, defaultValue)) continue
      out[key] = codec.serialize(value)
    }
    return out
  }

  return {
    keys,
    parse(raw) {
      const values: Record<string, unknown> = {}
      for (const [key, { codec, defaultValue }] of entries) {
        const value = Object.hasOwn(raw, key) ? read(codec, raw[key]) : undefined
        values[key] = value === undefined ? copy(defaultValue) : value
      }
      return values as ValuesOf<S>
    },
    serialize,
    toRouter(values) {
      const out: Record<string, string | undefined> = {}
      for (const key of keys) out[key] = undefined
      return Object.assign(out, serialize(values))
    },
  }
}
