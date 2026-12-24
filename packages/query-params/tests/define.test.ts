import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  boolean,
  createCodec,
  date,
  defineQueryParams,
  integer,
  json,
  list,
  oneOf,
  string,
  type QueryParamValues,
} from '@veneer-ts/query-params'

const search = defineQueryParams({
  q: string,
  page: integer.default(1),
  sort: oneOf(['new', 'old']).default('new'),
  tags: list(string).default([]),
  from: date,
  open: boolean.default(false),
})

type Search = QueryParamValues<typeof search>

describe('defineQueryParams: the types', () => {
  it('infers the type of each value from its codec and its default', () => {
    expectTypeOf<Search>().toEqualTypeOf<{
      q: string | undefined
      page: number
      sort: 'new' | 'old'
      tags: string[]
      from: Date | undefined
      open: boolean
    }>()
    expectTypeOf(search.parse({})).toEqualTypeOf<Search>()
    expectTypeOf(search.keys).toEqualTypeOf<
      readonly ('q' | 'page' | 'sort' | 'tags' | 'from' | 'open')[]
    >()
  })

  it('takes a part of the values to serialize', () => {
    // Plain assignments: each one typechecks.
    const some: Parameters<typeof search.serialize>[0] = { page: 2 }
    const none: Parameters<typeof search.serialize>[0] = {}
    const sort: Search['sort'] = 'old'
    expect([some, none, sort]).toHaveLength(3)
  })
})

describe('defineQueryParams: parse', () => {
  it('gives the default for each missing value', () => {
    expect(search.parse({})).toEqual({
      q: undefined,
      page: 1,
      sort: 'new',
      tags: [],
      from: undefined,
      open: false,
    })
  })

  it('reads the strings of the URL into typed values', () => {
    expect(
      search.parse({
        q: 'ember',
        page: '2',
        sort: 'old',
        tags: 'a,b',
        from: '2026-12-05',
        open: '1',
      }),
    ).toEqual({
      q: 'ember',
      page: 2,
      sort: 'old',
      tags: ['a', 'b'],
      from: new Date(Date.UTC(2026, 11, 5)),
      open: true,
    })
  })

  it('gives the default for each bad value, and does not throw', () => {
    expect(
      search.parse({ page: '2x', sort: 'bogus', from: '2026-02-30', open: 'maybe', tags: {} }),
    ).toEqual(search.parse({}))
  })

  it('ignores the keys that the definition does not have', () => {
    expect(search.parse({ extra: 'x', page: '3' })).toEqual({ ...search.parse({}), page: 3 })
  })

  it('reads the forms that the Ember router can give', () => {
    // `?tags[]=a&tags[]=b`: Ember gives an array of strings.
    expect(search.parse({ tags: ['a', 'b,c'] }).tags).toEqual(['a', 'b,c'])
    // An array for a param that is not a list is a bad value.
    expect(search.parse({ page: ['1', '2'] }).page).toBe(1)
    expect(search.parse({ q: ['a', 'b'] }).q).toBeUndefined()
    // A controller with a default of the same name gives a number or a boolean.
    expect(search.parse({ page: 4, open: true })).toMatchObject({ page: 4, open: true })
    // An array with an item that is not a string is a bad value, for a list too.
    expect(search.parse({ tags: ['a', 1] }).tags).toEqual([])
    // `undefined` and `null` are missing values.
    expect(search.parse({ page: undefined, q: null })).toMatchObject({ page: 1, q: undefined })
  })

  it('does not read the keys of the Object prototype', () => {
    const odd = defineQueryParams({ constructor: string, toString: string.default('x') })
    expect(odd.parse({})).toEqual({ constructor: undefined, toString: 'x' })
  })

  it('gives a new copy of a default each time', () => {
    const first = search.parse({})
    first.tags.push('changed')
    expect(search.parse({}).tags).toEqual([])
    const withDate = defineQueryParams({ from: date.default(new Date(Date.UTC(2026, 0, 1))) })
    withDate.parse({}).from.setUTCFullYear(1999)
    expect(withDate.parse({}).from.getUTCFullYear()).toBe(2026)
  })

  it('keeps the class of a default value that a custom codec makes', () => {
    class Money {
      readonly cents: number
      constructor(cents: number) {
        this.cents = cents
      }
      format() {
        return `$${(this.cents / 100).toFixed(2)}`
      }
    }
    const money = createCodec(
      raw => new Money(Number(raw)),
      (value: Money) => String(value.cents),
    )
    const d = defineQueryParams({
      price: money.default(new Money(500)),
      prices: list(money).default([new Money(100), new Money(250)]),
    })
    const values = d.parse({})
    expect(values.price.format()).toBe('$5.00')
    expect(values.prices.map(price => price.format())).toEqual(['$1.00', '$2.50'])
    // The default itself stays out of the URL.
    expect(d.serialize(values)).toEqual({})
  })

  it('takes a default that has no structured clone', () => {
    const url = createCodec(
      raw => ({ href: raw, open: () => raw }),
      value => value.href,
    )
    const d = defineQueryParams({ next: url.default({ href: '/', open: () => '/' }) })
    expect(d.parse({}).next.open()).toBe('/')
  })

  it('copies the contents of a default object, a Map and a Set', () => {
    const any = <T>() => json((value: unknown): value is T => value !== undefined)
    const d = defineQueryParams({
      range: any<{ at: { min: number }[] }>().default({ at: [{ min: 1 }] }),
      map: any<Map<string, number>>().default(new Map([['a', 1]])),
      set: any<Set<string>>().default(new Set(['a'])),
    })
    const first = d.parse({})
    first.range.at[0]!.min = 9
    first.map.set('b', 2)
    first.set.add('b')
    expect(d.parse({})).toEqual({
      range: { at: [{ min: 1 }] },
      map: new Map([['a', 1]]),
      set: new Set(['a']),
    })
  })

  it('gives the default when a custom codec throws', () => {
    const fragile = defineQueryParams({
      n: createCodec<number>(() => {
        throw new Error('bad codec')
      }, String).default(0),
    })
    expect(fragile.parse({ n: '1' })).toEqual({ n: 0 })
  })
})

describe('defineQueryParams: serialize', () => {
  it('omits each value that is equal to its default, and each undefined value', () => {
    expect(
      search.serialize({
        q: undefined,
        page: 1,
        sort: 'new',
        tags: [],
        from: undefined,
        open: false,
      }),
    ).toEqual({})
  })

  it('writes each other value as a string', () => {
    expect(
      search.serialize({
        q: 'ember',
        page: 2,
        sort: 'old',
        tags: ['a', 'b'],
        from: new Date('2026-12-05'),
        open: true,
      }),
    ).toEqual({
      q: 'ember',
      page: '2',
      sort: 'old',
      tags: 'a,b',
      from: '2026-12-05',
      open: 'true',
    })
  })

  it('compares lists, dates and JSON values by their contents', () => {
    const d = defineQueryParams({
      tags: list(string).default(['a', 'b']),
      from: date.default(new Date('2026-01-01')),
      range: json(
        (value: unknown): value is { min: number; max: number } =>
          typeof value === 'object' && value !== null,
      ).default({ min: 1, max: 5 }),
    })
    expect(
      d.serialize({
        tags: ['a', 'b'],
        from: new Date('2026-01-01'),
        range: { max: 5, min: 1 },
      }),
    ).toEqual({})
    expect(
      d.serialize({ tags: ['b', 'a'], from: new Date('2026-01-02'), range: { min: 1, max: 6 } }),
    ).toEqual({ tags: 'b,a', from: '2026-01-02', range: '{"min":1,"max":6}' })
  })

  it('reads back each value that it writes', () => {
    const values: Search[] = [
      search.parse({}),
      {
        q: 'a b',
        page: 3,
        sort: 'old',
        tags: ['x', 'y,z'],
        from: new Date('2026-12-05'),
        open: true,
      },
      { q: '', page: -1, sort: 'new', tags: ['only'], from: undefined, open: false },
    ]
    for (const value of values) expect(search.parse(search.serialize(value))).toEqual(value)
  })
})

describe('defineQueryParams: toRouter', () => {
  it('gives each key, with undefined for a default, so that Ember removes it from the URL', () => {
    expect(search.toRouter({ page: 2, sort: 'new' })).toEqual({
      q: undefined,
      page: '2',
      sort: undefined,
      tags: undefined,
      from: undefined,
      open: undefined,
    })
  })
})

describe('defineQueryParams: keys', () => {
  it('lists the keys in the order of the definition', () => {
    expect(search.keys).toEqual(['q', 'page', 'sort', 'tags', 'from', 'open'])
  })
})
