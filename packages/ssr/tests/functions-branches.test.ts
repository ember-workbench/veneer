// The exact messages of each rejection branch of the schema reader, the schema check and the
// form state reader. They pin the text that each host adapter shows.
import { describe, expect, it } from 'vitest'
import {
  checkFunctionArgs,
  formArgs,
  formValues,
  FunctionCallError,
  ManifestError,
  parseFormState,
  parseManifest,
  type FormFields,
  type FunctionObjectSchema,
} from '@veneer-ts/ssr'

const noArgs = { type: 'object', properties: {}, required: [], additionalProperties: false }
const withResult = (result: unknown) => ({
  version: 1,
  functions: [{ name: 'f', runtime: 'host', args: noArgs, result }],
})
const object = (properties: Record<string, unknown>, required: unknown = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})

describe('the schema reader: each message', () => {
  const bad: [unknown, string][] = [
    ['text', 'f.result: a schema must be an object'],
    [{ enum: ['a'], type: 'string' }, 'f.result: an enum has no key "type"'],
    [{ enum: 'a' }, 'f.result: enum must be a list of values'],
    [{ enum: [] }, 'f.result: enum must be a list of values'],
    [{ enum: [1.5] }, 'f.result: each enum value must be a string or an integer'],
    [{ enum: ['a', 'a'] }, 'f.result: enum has a value two times'],
    [{}, 'f.result: a schema must have a type or an enum'],
    [{ format: 'x' }, 'f.result: a schema has no key "format"'],
    [
      { type: 'date' },
      'f.result: type must be one of string, integer, number, boolean, null, array, object, or [<type>, "null"]',
    ],
    [
      { type: ['string', 'integer'] },
      'f.result: type must be one of string, integer, number, boolean, null, array, object, or [<type>, "null"]',
    ],
    [
      { type: ['string', 'null', 'null'] },
      'f.result: type must be one of string, integer, number, boolean, null, array, object, or [<type>, "null"]',
    ],
    [{ type: 'string', minimum: 1 }, 'f.result: a schema of type string has no key "minimum"'],
    [{ type: 'string', maxLength: -1 }, 'f.result: maxLength must be an integer of 0 or more'],
    [
      { type: 'array', items: { type: 'null' }, minItems: 1.5 },
      'f.result: minItems must be an integer of 0 or more',
    ],
    [{ type: 'number', maximum: 'a' }, 'f.result: maximum must be a number'],
    [{ type: 'number', minimum: Infinity }, 'f.result: minimum must be a number'],
    [
      { type: 'string', minLength: 3, maxLength: 2 },
      'f.result: minLength must not be more than maxLength',
    ],
    [
      { type: 'integer', minimum: 3, maximum: 2 },
      'f.result: minimum must not be more than maximum',
    ],
    [
      { type: 'array', items: { type: 'null' }, minItems: 3, maxItems: 2 },
      'f.result: minItems must not be more than maxItems',
    ],
    [{ type: 'array' }, 'f.result: an array schema must have items'],
    [{ type: 'array', items: 1 }, 'f.result.items: a schema must be an object'],
    [
      { type: 'object', properties: {}, required: [] },
      'f.result: additionalProperties must be false',
    ],
    [
      { type: 'object', additionalProperties: false, required: [] },
      'f.result: properties must be an object',
    ],
    [
      { type: 'object', additionalProperties: false, properties: {} },
      'f.result: required must be a list',
    ],
    [object({ postId: { type: 'null' } }), 'f.result: property "postId" must be in kebab case'],
    [object({ a: 5 }), 'f.result.properties.a: a schema must be an object'],
    [object({}, ['a']), 'f.result: required has "a", not a property'],
    [object({}, [1]), 'f.result: required has "1", not a property'],
    [object({ a: { type: 'null' } }, ['a', 'a']), 'f.result: required has a key two times'],
  ]
  it.each(bad)('refuses %j', (schema, message) => {
    expect(() => parseManifest(withResult(schema))).toThrow(new ManifestError(message))
  })

  it('reads a nullable pair, a list, an object and an enum', () => {
    const schema = object(
      {
        a: { type: ['string', 'null'], maxLength: 3 },
        b: { type: 'array', items: { enum: ['x', 1] } },
      },
      ['a'],
    )
    expect(parseManifest(withResult(schema)).functions[0]!.result).toEqual(schema)
  })
})

describe('the manifest: each message', () => {
  const entry = { name: 'f', runtime: 'host', args: noArgs, result: { type: 'null' } }
  const bad: [unknown, string][] = [
    [[], 'a manifest must be an object'],
    [{ version: 1, functions: [], extra: 1 }, 'a manifest has no key "extra"'],
    [{ version: 2, functions: [] }, 'version must be 1'],
    [{ version: 1, functions: {} }, 'functions must be a list'],
    [{ version: 1, functions: [1] }, 'functions.0 must be an object'],
    [
      { version: 1, functions: [{ ...entry, name: 'aB' }] },
      'functions.0: name must be in kebab case',
    ],
    [{ version: 1, functions: [{ ...entry, extra: 1 }] }, 'f: a function has no key "extra"'],
    [{ version: 1, functions: [entry, entry] }, 'two functions have the name f'],
    [
      { version: 1, functions: [{ ...entry, runtime: 'php' }] },
      'f: runtime must be "host" or "js"',
    ],
    [
      { version: 1, functions: [{ ...entry, args: { type: 'string' } }] },
      'f.args: args must be an object schema that cannot be null',
    ],
    [
      { version: 1, functions: [{ ...entry, args: { ...noArgs, type: ['object', 'null'] } }] },
      'f.args: args must be an object schema that cannot be null',
    ],
    [
      { version: 1, functions: [{ ...entry, args: { enum: ['a'] } }] },
      'f.args: args must be an object schema that cannot be null',
    ],
  ]
  it.each(bad)('refuses %j', (value, message) => {
    expect(() => parseManifest(value)).toThrow(new ManifestError(message))
  })
})

describe('the schema check: each message', () => {
  const schema = (properties: Record<string, unknown>, required: string[] = []) =>
    object(properties, required) as FunctionObjectSchema
  const fieldsOf = (s: FunctionObjectSchema, args: Record<string, unknown>) => {
    const result = checkFunctionArgs(s, args)
    return result.ok ? result.value : result.fields
  }

  it('says each message of a bad value', () => {
    const s = schema({
      choice: { enum: ['a', 2] },
      text: { type: 'string', minLength: 2, maxLength: 3 },
      maybe: { type: ['string', 'null'] },
      list: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 2 },
      int: { type: 'integer', minimum: 1, maximum: 5 },
      num: { type: 'number', minimum: 0.5, maximum: 1.5 },
      flag: { type: 'boolean' },
      nothing: { type: 'null' },
      thing: { type: 'object', additionalProperties: false, properties: {}, required: [] },
    })
    expect(
      fieldsOf(s, {
        choice: 'b',
        text: 'a',
        maybe: 1,
        list: [],
        int: 0,
        num: 2,
        flag: 'x',
        nothing: 0,
        thing: [],
      }),
    ).toEqual({
      choice: ['must be one of "a", 2'],
      text: ['must have 2 characters or more'],
      maybe: ['must be a string or null'],
      list: ['must have 1 item or more'],
      int: ['must be 1 or more'],
      num: ['must be 1.5 or less'],
      flag: ['must be true or false'],
      nothing: ['must be null'],
      thing: ['must be an object'],
    })
    expect(fieldsOf(s, { text: 'abcd', list: [1, 2, 3], int: 6, num: 0.1 })).toMatchObject({
      text: ['must have 3 characters or fewer'],
      list: ['must have 2 items or fewer'],
      int: ['must be 5 or less'],
      num: ['must be 0.5 or more'],
    })
    expect(fieldsOf(s, { int: 1.5, list: ['a'], text: 5 })).toMatchObject({
      int: ['must be an integer'],
      'list.0': ['must be an integer'],
      text: ['must be a string'],
    })
    expect(fieldsOf(s, { list: 'x', num: Infinity })).toMatchObject({
      list: ['must be a list'],
      num: ['must be a number'],
    })
  })

  it('counts a character as a code point, and accepts a null', () => {
    const s = schema({
      text: { type: 'string', maxLength: 1 },
      maybe: { type: ['string', 'null'] },
    })
    expect(fieldsOf(s, { text: '😀', maybe: null })).toEqual({ text: '😀', maybe: null })
  })

  it('says required, not allowed, in a list and in an object, in order', () => {
    const inner = object({ n: { type: 'integer' } }, ['n'])
    const s = schema({ b: inner, a: { type: 'array', items: inner } }, ['a', 'b'])
    expect(checkFunctionArgs(s, { z: 1, a: [{}, { n: 'x', y: 1 }] })).toEqual({
      ok: false,
      fields: {
        'a.0.n': ['is required'],
        'a.1.n': ['must be an integer'],
        'a.1.y': ['is not allowed'],
        b: ['is required'],
        z: ['is not allowed'],
      },
    })
  })

  it('keeps __proto__ as a key', () => {
    const s = schema({ a: { type: 'null' } })
    const result = checkFunctionArgs(s, JSON.parse('{"__proto__": 1}'))
    expect(result.ok).toBe(false)
    expect(Object.keys((result as { fields: object }).fields)).toEqual(['__proto__'])
  })
})

describe('the form state reader: each message', () => {
  const state = { name: 'f', error: { kind: 'invalid', fields: { a: ['x'] } }, values: { a: 'x' } }
  const bad: [unknown, string][] = [
    [[], 'a form state must be an object'],
    [{ ...state, extra: 1 }, 'a form state has no key "extra"'],
    [{ ...state, name: 'aB' }, 'name must be in kebab case'],
    [{ ...state, error: 1 }, 'error must have a kind: invalid, forbidden, not-found, failed'],
    [
      { ...state, error: { kind: 'x' } },
      'error must have a kind: invalid, forbidden, not-found, failed',
    ],
    [{ ...state, error: { kind: 'invalid', extra: 1 } }, 'an error has no key "extra"'],
    [
      { ...state, error: { kind: 'failed', fields: {} } },
      'error.fields must be lists of texts, for the kind invalid only',
    ],
    [
      { ...state, error: { kind: 'invalid', fields: 1 } },
      'error.fields must be lists of texts, for the kind invalid only',
    ],
    [
      { ...state, error: { kind: 'invalid', fields: { a: 'x' } } },
      'error.fields must be lists of texts, for the kind invalid only',
    ],
    [{ ...state, values: 1 }, 'values must be texts or lists of texts'],
    [{ ...state, values: { a: 1 } }, 'values must be texts or lists of texts'],
    [{ ...state, values: { a: [1] } }, 'values must be texts or lists of texts'],
  ]
  it.each(bad)('refuses %j', (value, message) => {
    expect(() => parseFormState(value)).toThrow(new FunctionCallError(message))
  })

  it('reads the three forms of a state', () => {
    expect(parseFormState(state)).toEqual(state)
    expect(parseFormState({ name: 'f', error: { kind: 'failed' } })).toEqual({
      name: 'f',
      error: { kind: 'failed' },
    })
    expect(
      parseFormState({ name: 'f', error: { kind: 'invalid', fields: {} }, values: { a: ['x'] } }),
    ).toEqual({ name: 'f', error: { kind: 'invalid', fields: {} }, values: { a: ['x'] } })
  })
})

describe('the form fields of a post', () => {
  const s = object(
    {
      tags: { type: 'array', items: { type: 'integer' } },
      note: { type: ['string', 'null'] },
      title: { type: 'string' },
      nothing: { type: 'null' },
      kind: { enum: ['a', 7] },
      ok: { type: 'boolean' },
      ratio: { type: 'number' },
      author: object({ name: { type: 'string' }, 'user-id': { type: 'integer' } }),
      'secret-password': { type: 'string' },
    },
    ['title'],
  ) as FunctionObjectSchema
  const fields = (...pairs: [string, string][]): FormFields => pairs

  it('reads each type, an unknown name and a clash', () => {
    expect(
      formArgs(
        s,
        fields(
          ['tags', '1'],
          ['tags', '2'],
          ['note', ''],
          ['title', ''],
          ['nothing', ''],
          ['kind', '7'],
          ['ok', 'on'],
          ['ratio', '1e2'],
          ['author.name', 'n'],
          ['author.user-id', 'x'],
          ['other', 'a'],
          ['other', 'b'],
          ['_veneer_return', '/'],
          ['csrf', 't'],
        ),
        'csrf',
      ),
    ).toEqual({
      tags: [1, 2],
      note: null,
      title: '',
      nothing: null,
      kind: 7,
      ok: true,
      ratio: 100,
      author: { name: 'n', 'user-id': 'x' },
      other: 'b',
    })
    expect(formArgs(s, fields(['kind', 'b'], ['ok', 'false'], ['ok', 'maybe']))).toEqual({
      kind: 'b',
      ok: 'maybe',
    })
    expect(formArgs(s, fields(['author', 'x'], ['author.name', 'y']))).toEqual({
      author: 'x',
      'author.name': 'y',
      ok: false,
    })
    expect(
      formArgs(s, fields(['title', 'a'], ['title', 'b'], ['tags', '1'], ['ratio', 'x'])),
    ).toEqual({
      title: 'b',
      tags: [1],
      ratio: 'x',
      ok: false,
    })
  })

  it('gives false to an unchecked box in a nested object', () => {
    const nested = object({
      inner: object({ name: { type: 'string' }, on: { type: 'boolean' } }),
    }) as FunctionObjectSchema
    expect(formArgs(nested, fields(['inner.name', 'x']))).toEqual({
      inner: { name: 'x', on: false },
    })
  })

  it('keeps the texts for the cookie, and drops each password', () => {
    expect(
      formValues(
        s,
        fields(
          ['tags', '1'],
          ['tags', '2'],
          ['title', 'a'],
          ['title', 'b'],
          ['secret-password', 'x'],
          ['author.password', 'x'],
          ['_veneer_return', '/'],
          ['csrf', 't'],
          ['other', 'o'],
        ),
        'csrf',
      ),
    ).toEqual({ tags: ['1', '2'], title: 'b', other: 'o' })
  })
})
