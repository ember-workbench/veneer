// The conversion of the JSON Schema of a library to the subset, with hand-made schemas, so each
// branch of the conversion has a test.
import { describe, expect, it } from 'vitest'
import {
  functionManifest,
  ManifestError,
  serverFunction,
  type StandardJSONSchema,
} from '@veneer-ts/ssr'

const schemaOf = (json: unknown): StandardJSONSchema =>
  ({
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: () => ({ value: null }),
      jsonSchema: { input: () => json, output: () => json },
    },
  }) as unknown as StandardJSONSchema

const manifestOf = (args: unknown, result: unknown = { type: 'null' }) =>
  functionManifest({
    someName: serverFunction({
      args: schemaOf(args),
      result: schemaOf(result),
      run: () => null as never,
    }),
  }).functions[0]!

const SAFE = Number.MAX_SAFE_INTEGER
const args = (properties: Record<string, unknown>, required: unknown = []) => ({
  type: 'object',
  properties,
  required,
})

describe('the conversion of a JSON Schema to the subset', () => {
  it('drops the annotations, and sets additionalProperties to false', () => {
    const entry = manifestOf({ ...args({}), title: 'T', description: 'D', $schema: 'x' })
    expect(entry.args).toEqual({
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    })
  })

  it('keeps additionalProperties: false, and gives an object with no lists the empty lists', () => {
    expect(manifestOf({ type: 'object', additionalProperties: false }).args).toEqual({
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    })
  })

  it('writes a nullable value with the null in either place of anyOf', () => {
    const entry = manifestOf(
      args({
        first: { anyOf: [{ type: 'string', maxLength: 3 }, { type: 'null' }] },
        second: { anyOf: [{ type: 'null' }, { type: 'integer' }], description: 'D' },
      }),
    )
    expect(entry.args.properties).toEqual({
      first: { type: ['string', 'null'], maxLength: 3 },
      second: { type: ['integer', 'null'] },
    })
  })

  it('refuses an anyOf that is not a pair of a schema and null', () => {
    const one = { anyOf: [{ type: 'string' }] }
    const two = { anyOf: [{ type: 'string' }, { type: 'integer' }] }
    const three = { anyOf: [{ type: 'string' }, { type: 'null', description: 'x' }] }
    for (const [name, schema] of Object.entries({ one, two, three }))
      expect(() => manifestOf(args({ [name]: schema })), name).toThrow(
        new ManifestError(`some-name.args.properties.${name}: a schema has no key "anyOf"`),
      )
  })

  it('removes the type of an enum, and the safe bounds of an integer', () => {
    const entry = manifestOf(
      args({
        choice: { type: 'string', enum: ['a', 'b'] },
        whole: { type: 'integer', minimum: -SAFE, maximum: SAFE },
        bounded: { type: 'integer', minimum: 2, maximum: 9 },
        loose: { type: 'number', minimum: -SAFE, maximum: SAFE },
      }),
    )
    expect(entry.args.properties).toEqual({
      choice: { enum: ['a', 'b'] },
      whole: { type: 'integer' },
      bounded: { type: 'integer', minimum: 2, maximum: 9 },
      loose: { type: 'number', minimum: -SAFE, maximum: SAFE },
    })
  })

  it('converts the items of a list and the keys of a nested object to kebab case', () => {
    const entry = manifestOf(
      args(
        { postIds: { type: 'array', items: args({ userId: { type: 'integer' } }, ['userId']) } },
        ['postIds'],
      ),
    )
    expect(entry.args).toEqual({
      type: 'object',
      properties: {
        'post-ids': {
          type: 'array',
          items: {
            type: 'object',
            properties: { 'user-id': { type: 'integer' } },
            required: ['user-id'],
            additionalProperties: false,
          },
        },
      },
      required: ['post-ids'],
      additionalProperties: false,
    })
  })

  it('names the path of a key that is not in camel case', () => {
    expect(() => manifestOf(args({ a: args({ post_id: { type: 'null' } }) }))).toThrow(
      new ManifestError('some-name.args.properties.a: "post_id" is not a name in camel case'),
    )
    expect(() => manifestOf(args({}, ['post_id']))).toThrow(
      new ManifestError('some-name.args: "post_id" is not a name in camel case'),
    )
  })

  it('leaves a required that is not a list, and properties that are not an object, to the reader', () => {
    expect(() => manifestOf({ type: 'object', properties: {}, required: 'a' })).toThrow(
      new ManifestError('some-name.args: required must be a list'),
    )
    expect(() => manifestOf({ type: 'object', properties: 1, required: [] }).args).not.toThrow()
  })

  it('names the path of an error that the schema function throws', () => {
    const bad = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: () => ({ value: null }),
        jsonSchema: {
          input: () => {
            throw new Error('no schema')
          },
          output: () => ({ type: 'null' }),
        },
      },
    }
    expect(() =>
      functionManifest({
        someName: serverFunction({
          args: bad as unknown as StandardJSONSchema,
          result: schemaOf({ type: 'null' }),
          run: () => null as never,
        }),
      }),
    ).toThrow(new ManifestError('some-name.args: no schema'))
  })
})
