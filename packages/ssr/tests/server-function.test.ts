import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import {
  createFunctionHandler,
  FUNCTION_PREFIX,
  functionManifest,
  isServerFunction,
  ManifestError,
  manifestJson,
  serverFunction,
} from '@veneer-ts/ssr'
import * as fixtureFunctions from './functions/fixture-functions'
import { manifestText } from './functions/reference-host'
import { functionSuite } from './functions/suite'

const none = z.object({})
const manifestOf = (functions: Record<string, unknown>) => manifestJson(functionManifest(functions))
const one = (args: z.ZodType, result: z.ZodType = z.null()) => ({
  someName: serverFunction({ args, result, run: () => null as never }),
})

describe('serverFunction', () => {
  it('marks the function, so the manifest and the hosts find it', () => {
    expect(isServerFunction(fixtureFunctions.echo)).toBe(true)
    expect(isServerFunction(fixtureFunctions.helper)).toBe(false)
    expect(isServerFunction({ args: none, result: none, run: () => null })).toBe(false)
  })

  it('refuses a schema with no Standard JSON Schema', () => {
    const plain = { '~standard': { version: 1, vendor: 'x', validate: () => ({ value: 1 }) } }
    expect(() =>
      serverFunction({ args: plain as never, result: none, run: () => null as never }),
    ).toThrow('args must give its JSON Schema (~standard.jsonSchema): use Zod 4.2 or later')
  })
})

const names = JSON.parse(
  readFileSync(new URL('fixtures/function-names.json', import.meta.url), 'utf8'),
) as { valid: { kebab: string; camel: string }[]; invalidCamel: string[] }

describe('functionManifest', () => {
  it.each(names.valid)('gives the export $camel the wire name $kebab', ({ camel, kebab }) => {
    const fn = one(none).someName
    expect(functionManifest({ [camel]: fn }).functions[0]!.name).toBe(kebab)
  })

  it.each(names.invalidCamel)('refuses the export name %j', name => {
    expect(() => functionManifest({ [name]: one(none).someName })).toThrow(
      new ManifestError(
        `the export "${name}" must have a name in camel case, for example createComment`,
      ),
    )
  })

  it('writes the manifest of the fixture functions, byte for byte', () => {
    expect(manifestOf(fixtureFunctions)).toBe(manifestText)
  })

  it('gives the wire name of an export in kebab case', () => {
    expect(functionManifest(one(none)).functions.map(f => f.name)).toEqual(['some-name'])
  })

  it('refuses an export name that is not in camel case', () => {
    expect(() => functionManifest({ some_name: one(none).someName })).toThrow(
      'the export "some_name" must have a name in camel case, for example createComment',
    )
  })

  it.each([
    [
      'a format',
      z.object({ mail: z.email() }),
      'some-name.args.properties.mail: a schema of type string has no key "format"',
    ],
    [
      'an exclusive bound',
      z.object({ n: z.number().gt(1) }),
      'some-name.args.properties.n: a schema of type number has no key "exclusiveMinimum"',
    ],
    [
      'a default',
      z.object({ n: z.number().default(1) }),
      'some-name.args.properties.n: a schema of type number has no key "default"',
    ],
    [
      'an object with more keys',
      z.looseObject({}),
      'some-name.args: additionalProperties must be false',
    ],
    [
      'a union',
      z.object({ n: z.union([z.string(), z.number()]) }),
      'some-name.args.properties.n: type must be one of string, integer, number, boolean, null, array, object, or [<type>, "null"]',
    ],
    [
      'a union of objects',
      z.object({ n: z.union([z.object({}), z.null(), z.string()]) }),
      'some-name.args.properties.n: a schema has no key "anyOf"',
    ],
    [
      'an enum or null',
      z.object({ n: z.enum(['a']).nullable() }),
      'some-name.args.properties.n: an enum cannot be null',
    ],
    [
      'a key that is not in camel case',
      z.object({ post_id: z.string() }),
      'some-name.args: "post_id" is not a name in camel case',
    ],
  ])('refuses %s', (_name, args, message) => {
    expect(() => functionManifest(one(args))).toThrow(new ManifestError(message))
  })

  it('refuses args that are not an object', () => {
    expect(() => functionManifest(one(z.string()))).toThrow(
      'some-name.args: args must be an object schema that cannot be null',
    )
  })
})

describe('createFunctionHandler', () => {
  it('refuses a function with a schema that cannot convert when it starts', () => {
    expect(() => createFunctionHandler({ functions: one(z.object({ a: z.email() })) })).toThrow(
      ManifestError,
    )
  })
})

describe('a form post on a Node host', () => {
  const handler = createFunctionHandler({
    functions: fixtureFunctions,
    logger: { warn() {}, error() {} },
  })
  const post = (url: string, extra: Record<string, string> = {}) =>
    handler(
      new Request(url, {
        method: 'POST',
        headers: {
          origin: new URL(url).origin,
          'content-type': 'application/x-www-form-urlencoded',
          ...extra,
        },
        // The last return path of the form wins.
        body: '_veneer_return=%2Fx&_veneer_return=%2Fposts%2F1',
      }),
      'fail',
    )

  it('gives the cookie Secure on HTTPS', async () => {
    const response = await post('https://app.test/_veneer/fn/fail')
    expect(response.status).toBe(303)
    expect(response.headers.get('set-cookie')).toMatch(/^__Host-veneer-form=.*; HttpOnly; Secure$/)
  })

  it('gives no Secure on HTTP', async () => {
    const response = await post('http://app.test/_veneer/fn/fail')
    expect(response.headers.get('location')).toBe('/posts/1')
    expect(response.headers.get('set-cookie')).toMatch(/^veneer-form=.*; HttpOnly$/)
  })

  it('refuses a multipart form with no Veneer-Function header (415)', async () => {
    const response = await post('http://app.test/_veneer/fn/fail', {
      'content-type': 'multipart/form-data; boundary=x',
    })
    expect(response.status).toBe(415)
  })
})

describe('the signal of a run on a Node host', () => {
  const signals: AbortSignal[] = []
  const handler = createFunctionHandler({
    functions: {
      keep: serverFunction({
        args: none,
        result: z.null(),
        run: (_args, { signal }) => {
          signals.push(signal)
          return null
        },
      }),
    },
  })
  const post = (signal?: AbortSignal) =>
    handler(
      new Request('http://app.test/_veneer/fn/keep', {
        method: 'POST',
        headers: {
          origin: 'http://app.test',
          'veneer-function': '1',
          'content-type': 'application/json',
        },
        body: '{"args":{}}',
        ...(signal ? { signal } : {}),
      }),
      'keep',
    )

  it('is the signal of the request: it aborts when the client aborts the request', async () => {
    const client = new AbortController()
    expect((await post(client.signal)).status).toBe(200)
    expect(signals.at(-1)!.aborted).toBe(false)
    client.abort()
    expect(signals.at(-1)!.aborted).toBe(true)
  })

  it('never aborts for a request with no signal, as from nodeFunctionRequest', async () => {
    expect((await post()).status).toBe(200)
    expect(signals.at(-1)).toBeInstanceOf(AbortSignal)
    expect(signals.at(-1)!.aborted).toBe(false)
  })
})

describe('the body of a refused call', () => {
  /** A body stream that records a cancel. */
  function body() {
    const state = { cancelled: false }
    const stream = new ReadableStream<Uint8Array>({
      pull: () => new Promise<void>(() => {}),
      cancel: () => {
        state.cancelled = true
      },
    })
    return { state, stream }
  }
  const handler = createFunctionHandler({ functions: fixtureFunctions })
  const headers = {
    origin: 'http://app.test',
    'veneer-function': '1',
    'content-type': 'application/json',
  }

  it.each([
    ['an Origin of a different site', { ...headers, origin: 'http://evil.test' }, 'nothing', 403],
    ['no Veneer-Function header', { ...headers, 'veneer-function': '0' }, 'nothing', 403],
    ['a name that the host did not declare', headers, 'drop-tables', 404],
    [
      'a content type that is not JSON',
      { ...headers, 'content-type': 'text/plain' },
      'nothing',
      415,
    ],
  ])('is cancelled, not read, for %s', async (_name, requestHeaders, name, status) => {
    const { state, stream } = body()
    // `duplex: 'half'` is necessary for a stream body in Node (undici).
    const init: RequestInit & { duplex: 'half' } = {
      method: 'POST',
      headers: requestHeaders,
      body: stream,
      duplex: 'half',
    }
    const response = await handler(new Request('http://app.test/', init), name)
    expect(response.status).toBe(status)
    expect(state.cancelled).toBe(true)
  })
})

// The handler with no framework: each case as a Web Request.
functionSuite(
  'fetch handler',
  async ({ functions, logger, allowedOrigins }) => {
    const handler = createFunctionHandler({ functions, logger, allowedOrigins })
    return {
      async post(url, headers, body) {
        const request = new Request(url, { method: 'POST', headers, body })
        const name = new URL(url).pathname.slice(FUNCTION_PREFIX.length)
        const response = await handler(request, name, () => ({ user: headers['x-user'] }))
        return {
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: await response.text(),
        }
      },
      close: async () => {},
    }
  },
  { https: true },
)
