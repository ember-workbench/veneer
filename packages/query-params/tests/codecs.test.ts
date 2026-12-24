import { afterEach, describe, expect, it } from 'vitest'
import {
  boolean,
  createCodec,
  date,
  integer,
  json,
  list,
  number,
  oneOf,
  string,
  type Codec,
} from '@veneer-ts/query-params'

// Each row: the raw value from the URL, and the value that `parse` gives. `undefined` is a bad
// value: the param then uses its default.
type Row<T> = readonly [raw: string, value: T | undefined]

function table<T>(codec: Codec<T>, rows: readonly Row<T>[]) {
  it.each(rows.map(([raw, value]) => ({ raw, value })))('parses $raw', ({ raw, value }) => {
    expect(codec.parse(raw)).toEqual(value)
  })
}

describe('string', () => {
  table(string, [
    ['ember', 'ember'],
    ['', ''],
    ['a,b', 'a,b'],
    ['100%', '100%'],
  ])

  it('writes the value as it is', () => {
    expect(string.serialize('a b')).toBe('a b')
  })
})

describe('number', () => {
  table(number, [
    ['12', 12],
    ['-1.5', -1.5],
    ['.5', 0.5],
    ['1e3', 1000],
    ['0', 0],
    // Number() accepts each of these. The codec does not.
    ['', undefined],
    [' 12', undefined],
    ['12abc', undefined],
    ['abc', undefined],
    ['0x10', undefined],
    ['NaN', undefined],
    ['Infinity', undefined],
    ['1e999', undefined],
    ['1_000', undefined],
  ])

  it('writes a finite number, and rejects NaN and Infinity', () => {
    expect(number.serialize(1.25)).toBe('1.25')
    expect(number.serialize(1e21)).toBe('1e+21')
    expect(number.parse(number.serialize(1e21))).toBe(1e21)
    expect(() => number.serialize(Number.NaN)).toThrow(RangeError)
    expect(() => number.serialize(Number.POSITIVE_INFINITY)).toThrow(RangeError)
  })
})

describe('integer', () => {
  table(integer, [
    ['2', 2],
    ['-7', -7],
    ['007', 7],
    ['1.5', undefined],
    ['1e3', undefined],
    ['', undefined],
    ['12abc', undefined],
    ['9007199254740993', undefined],
  ])

  it('writes an integer, and rejects other numbers', () => {
    expect(integer.serialize(42)).toBe('42')
    expect(() => integer.serialize(1.5)).toThrow(RangeError)
    expect(() => integer.serialize(Number.NaN)).toThrow(RangeError)
  })
})

describe('boolean', () => {
  table(boolean, [
    ['true', true],
    ['1', true],
    ['false', false],
    ['0', false],
    ['TRUE', undefined],
    ['yes', undefined],
    ['', undefined],
  ])

  it('writes "true" or "false"', () => {
    expect(boolean.serialize(true)).toBe('true')
    expect(boolean.serialize(false)).toBe('false')
  })
})

describe('date', () => {
  table(date, [
    ['2026-12-05', new Date(Date.UTC(2026, 11, 5))],
    ['2024-02-29', new Date(Date.UTC(2024, 1, 29))],
    ['2026-02-29', undefined],
    ['2026-13-01', undefined],
    ['2026-1-5', undefined],
    ['2026-12-05T10:00:00Z', undefined],
    ['20261205', undefined],
    ['', undefined],
  ])

  it('reads a year before 100 as that year', () => {
    expect(date.parse('0050-01-02')?.getUTCFullYear()).toBe(50)
    expect(date.serialize(date.parse('0050-01-02')!)).toBe('0050-01-02')
  })

  it('writes the UTC date, and rejects an invalid date', () => {
    expect(date.serialize(new Date('2026-12-05'))).toBe('2026-12-05')
    expect(date.serialize(new Date('2026-12-05T23:59:59Z'))).toBe('2026-12-05')
    expect(() => date.serialize(new Date(Number.NaN))).toThrow(RangeError)
  })

  describe('in each time zone', () => {
    const zone = process.env['TZ']
    afterEach(() => {
      if (zone === undefined) delete process.env['TZ']
      else process.env['TZ'] = zone
    })

    it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/St_Johns', 'UTC'])(
      'gives the same day in %s',
      tz => {
        process.env['TZ'] = tz
        // The time zone is in effect: the offset of a local date follows it.
        const offset = new Date(2026, 11, 5).getTimezoneOffset()
        expect(offset).toBe(
          { 'Pacific/Kiritimati': -840, 'Pacific/Pago_Pago': 660, 'America/St_Johns': 210 }[tz] ??
            0,
        )
        for (const raw of ['2026-12-05', '2026-03-29', '2026-10-25', '2027-01-01']) {
          expect(date.serialize(date.parse(raw)!)).toBe(raw)
        }
      },
    )
  })
})

describe('oneOf', () => {
  const sort = oneOf(['new', 'old'])
  table(sort, [
    ['new', 'new'],
    ['old', 'old'],
    ['NEW', undefined],
    ['', undefined],
    ['toString', undefined],
  ])

  it('writes the value as it is', () => {
    expect(sort.serialize('old')).toBe('old')
  })
})

describe('list', () => {
  table(list(string), [
    ['a,b', ['a', 'b']],
    ['a', ['a']],
    ['', []],
    ['a%2Cb,c', ['a,b', 'c']],
    ['100%25', ['100%']],
    // A "%" that is not an escape of the list stays as it is.
    ['100%', ['100%']],
  ])

  table(list(integer), [
    ['1,2,3', [1, 2, 3]],
    // One bad item makes the list bad.
    ['1,x,3', undefined],
    ['1,,3', undefined],
  ])

  it('writes the items with commas, and escapes a comma in an item', () => {
    expect(list(integer).serialize([1, 2])).toBe('1,2')
    expect(list(string).serialize(['a,b', 'c'])).toBe('a%2Cb,c')
    expect(list(string).serialize(['100%', '%2C'])).toBe('100%25,%252C')
    expect(list(string).serialize([])).toBe('')
  })

  it('rejects a list that the URL cannot hold: one item with an empty text', () => {
    expect(() => list(string).serialize([''])).toThrow(RangeError)
    expect(() => list(list(string)).serialize([[]])).toThrow(RangeError)
    // Two items have a comma between them, so the codec reads them back.
    expect(list(string).parse(list(string).serialize(['', '']))).toEqual(['', ''])
  })

  it('reads back each list that it writes', () => {
    const codec = list(string)
    for (const value of [['a'], ['a', 'b'], ['a,b', 'c%2C', '%', '%25,']]) {
      expect(codec.parse(codec.serialize(value))).toEqual(value)
    }
  })
})

describe('json', () => {
  interface Range {
    min: number
    max: number
  }
  const isRange = (value: unknown): value is Range =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>)['min'] === 'number' &&
    typeof (value as Record<string, unknown>)['max'] === 'number'
  const range = json(isRange)

  table(range, [
    ['{"min":1,"max":5}', { min: 1, max: 5 }],
    ['{"min":1}', undefined],
    ['not json', undefined],
    ['', undefined],
    ['null', undefined],
  ])

  it('writes JSON', () => {
    expect(range.serialize({ min: 1, max: 5 })).toBe('{"min":1,"max":5}')
  })
})

describe('createCodec', () => {
  it('makes a codec from two functions', () => {
    const upper = createCodec(
      raw => (/^[A-Z]+$/.test(raw) ? raw : undefined),
      (value: string) => value,
    )
    expect(upper.parse('ABC')).toBe('ABC')
    expect(upper.parse('abc')).toBeUndefined()
    expect(upper.default('X').defaultValue).toBe('X')
  })
})
