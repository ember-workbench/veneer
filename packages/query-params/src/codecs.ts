/**
 * The codecs: each one reads one query param value from the URL and writes it back.
 *
 * The Ember router gives each value of the URL as a string. It types a value only from the
 * default value on the controller (`_deserializeQueryParam` in `@ember/routing/router.ts`):
 * "abc" for a number default gives NaN, and "1" for a boolean default gives false. A codec
 * reads the string itself and gives `undefined` for a bad value. The definition then uses the
 * default (see `defineQueryParams`).
 */

/** Reads one query param value from the URL and writes it back. */
export interface Codec<T> {
  /**
   * Reads the raw value of the URL. Gives `undefined` for a bad value: the param then uses its
   * default. A built-in codec does not throw.
   */
  parse(raw: string): T | undefined
  /**
   * Writes the value for the URL. `parse(serialize(value))` gives the value back. A built-in
   * codec throws a `RangeError` for a value that `parse` cannot read back, such as `NaN`.
   */
  serialize(value: T): string
  /** A param with a default value. When the URL has no value or a bad value, it gives `value`. */
  default(value: T): Param<T>
}

/** A query param with a default value. A codec alone is a param with no default. */
export interface Param<T> {
  readonly codec: Codec<T>
  readonly defaultValue: T
}

/** Makes a codec from a `parse` and a `serialize` function. */
export function createCodec<T>(
  parse: (raw: string) => T | undefined,
  serialize: (value: T) => string,
): Codec<T> {
  const codec: Codec<T> = {
    parse,
    serialize,
    default: defaultValue => ({ codec, defaultValue }),
  }
  return codec
}

/** Any string, the empty string too. */
export const string: Codec<string> = createCodec(
  raw => raw,
  value => value,
)

// A decimal number, with an optional fraction and exponent. `Number()` also accepts "", " 12",
// "0x10" and "Infinity"; this pattern does not.
const DECIMAL = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/

/** A finite decimal number, such as "12", "-1.5" or "1e3". "1e999" (Infinity) is bad. */
export const number: Codec<number> = createCodec(
  raw => {
    const value = Number(raw)
    return DECIMAL.test(raw) && Number.isFinite(value) ? value : undefined
  },
  value => {
    if (!Number.isFinite(value)) throw new RangeError(`Not a finite number: ${value}`)
    return String(value)
  },
)

/** A safe integer in decimal digits, such as "2" or "-7". */
export const integer: Codec<number> = createCodec(
  raw => {
    if (!/^-?\d+$/.test(raw)) return undefined
    const value = Number(raw)
    return Number.isSafeInteger(value) ? value : undefined
  },
  value => {
    if (!Number.isSafeInteger(value)) throw new RangeError(`Not a safe integer: ${value}`)
    return String(value)
  },
)

/**
 * "true" or "1" is true, and "false" or "0" is false. The codec writes "true" or "false". The
 * Ember router reads a key with no value (`?open`) as "true", so `?open` is true too.
 */
export const boolean: Codec<boolean> = createCodec(
  raw =>
    raw === 'true' || raw === '1' ? true : raw === 'false' || raw === '0' ? false : undefined,
  value => (value ? 'true' : 'false'),
)

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * A calendar date as yyyy-mm-dd. The value is a `Date` at 00:00 UTC, the same value as
 * `new Date('2026-12-05')`. Read it with the UTC getters, such as `getUTCDate()`. The codec
 * writes the UTC date of the value, so the date is the same in each time zone.
 */
export const date: Codec<Date> = createCodec(
  raw => {
    const match = ISO_DATE.exec(raw)
    if (!match) return undefined
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
    // `Date.UTC(50, 0, 1)` is 1950. `setUTCFullYear` keeps a year before 100 as it is.
    const value = new Date(0)
    value.setUTCFullYear(year, month - 1, day)
    // A day that the month does not have (2026-02-30) moves to the next month: reject it.
    const same =
      value.getUTCFullYear() === year &&
      value.getUTCMonth() === month - 1 &&
      value.getUTCDate() === day
    return same ? value : undefined
  },
  value => {
    const year = value.getUTCFullYear()
    if (Number.isNaN(value.getTime()) || year < 0 || year > 9999) {
      throw new RangeError(`Not a date from year 0 to 9999: ${String(value)}`)
    }
    const pad = (part: number, size: number) => String(part).padStart(size, '0')
    return `${pad(year, 4)}-${pad(value.getUTCMonth() + 1, 2)}-${pad(value.getUTCDate(), 2)}`
  },
)

/** One of the given strings. Use it for an enum: `oneOf(['new', 'old'])`. */
export function oneOf<const V extends readonly [string, ...string[]]>(values: V): Codec<V[number]> {
  const allowed = new Set<string>(values)
  const isAllowed = (raw: string): raw is V[number] => allowed.has(raw)
  return createCodec(
    raw => (isAllowed(raw) ? raw : undefined),
    value => value,
  )
}

// The codecs that `list` makes. `defineQueryParams` reads the array that Ember gives for
// `?tags[]=a&tags[]=b` only for these.
const lists = new WeakSet<Codec<unknown>>()

/** True for a codec that `list` made. Not in the public API. */
export function isListCodec(codec: Codec<unknown>): boolean {
  return lists.has(codec)
}

/** Escapes the comma and the percent sign of one list item. Not in the public API. */
export function escapeItem(item: string): string {
  return item.replace(/[%,]/g, char => (char === '%' ? '%25' : '%2C'))
}

const unescapeItem = (item: string): string =>
  item.replace(/%(25|2C)/gi, (_match, code: string) => (code === '25' ? '%' : ','))

/**
 * A list in one param, with a comma between the items: `?tags=a,b`. The codec escapes a comma
 * in an item as `%2C` and a percent sign as `%25`. One bad item makes the list bad. The empty
 * string is the empty list, so the codec throws a `RangeError` for a list of one empty string.
 *
 * The stock Ember router writes an array param as JSON (`?tags=["a","b"]`, encoded), and throws
 * a `SyntaxError` for a value that is not JSON. `defineQueryParams` also reads the form
 * `?tags[]=a&tags[]=b`, for which the Ember URL parser gives an array.
 */
export function list<T>(item: Codec<T>): Codec<T[]> {
  const codec = createCodec<T[]>(
    raw => {
      if (raw === '') return []
      const values: T[] = []
      for (const part of raw.split(',')) {
        const value = item.parse(unescapeItem(part))
        if (value === undefined) return undefined
        values.push(value)
      }
      return values
    },
    values => {
      const text = values.map(value => escapeItem(item.serialize(value))).join(',')
      if (text === '' && values.length > 0) {
        throw new RangeError(
          'Not a list for the URL: one item with an empty text reads as no items',
        )
      }
      return text
    },
  )
  lists.add(codec)
  return codec
}

/**
 * A JSON value that `guard` accepts. Text that is not JSON, or a value that `guard` rejects, is a
 * bad value.
 */
export function json<T>(guard: (value: unknown) => value is T): Codec<T> {
  return createCodec(
    raw => {
      let value: unknown
      try {
        value = JSON.parse(raw)
      } catch {
        return undefined
      }
      return guard(value) ? value : undefined
    },
    value => JSON.stringify(value),
  )
}
