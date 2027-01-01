import { describe, expect, it } from 'vitest'
import {
  checkFunctionArgs,
  FORM_CONTENT_TYPE,
  FORM_COOKIE_DELETE,
  FORM_COOKIE_DELETE_SECURE,
  FORM_COOKIE_SECURE,
  formArgs,
  formCookie,
  formValues,
  FunctionCallError,
  parseFormBody,
  readFormCookie,
  returnPath,
  type FormState,
  type FunctionObjectSchema,
} from '@veneer-ts/ssr'
import * as fetchEntry from '@veneer-ts/ssr/fetch'
import { manifest } from './functions/reference-host'

const echo = manifest.functions.find(f => f.name === 'echo')!.args
const fields = (text: string) => parseFormBody(text)

describe('parseFormBody', () => {
  it('reads the fields in their order, with + as a space and the percent escapes', () => {
    expect(parseFormBody('a=1&b=x+y&a=%C3%A9%2B&c&=v&&d=')).toEqual([
      ['a', '1'],
      ['b', 'x y'],
      ['a', 'é+'],
      ['c', ''],
      ['', 'v'],
      ['d', ''],
    ])
  })

  it('reads the bytes of a body as UTF-8', () => {
    expect(parseFormBody(new TextEncoder().encode('t=é'))).toEqual([['t', 'é']])
    expect(parseFormBody(new Uint8Array())).toEqual([])
  })

  it('refuses bad UTF-8 and a percent sign that is not an escape (400)', () => {
    for (const body of [new Uint8Array([0x74, 0x3d, 0xff]), 't=%FF', 't=%zz', 't=%4', '%ED%A0%80'])
      expect(() => parseFormBody(body), String(body)).toThrow(FunctionCallError)
  })

  it('has the content type of a form', () => {
    expect(FORM_CONTENT_TYPE).toBe('application/x-www-form-urlencoded')
  })
})

describe('formArgs', () => {
  it('keeps the text of an integer with more than 17 characters', () => {
    expect(formArgs(echo, fields('count=12345678901234567'))['count']).toBe(
      Number('12345678901234567'),
    )
    expect(formArgs(echo, fields('count=-1234567890123456'))['count']).toBe(-1234567890123456)
    expect(formArgs(echo, fields('count=123456789012345678'))['count']).toBe('123456789012345678')
    expect(formArgs(echo, fields('count=-12345678901234567'))['count']).toBe('-12345678901234567')
    expect(formArgs(echo, fields(`count=${'9'.repeat(5000)}`))['count']).toBe('9'.repeat(5000))
  })

  it('reads many fields of one name in linear time', () => {
    const many = Array.from({ length: 30_000 }, () => ['tags', 'x'] as [string, string])
    const start = performance.now()
    expect((formArgs(echo, many)['tags'] as string[]).length).toBe(30_000)
    expect(performance.now() - start).toBeLessThan(200)
  })

  it('converts each type of the schema', () => {
    const args = formArgs(
      echo,
      fields(
        'text=Hi&tags=a&tags=b&flag=on&ratio=-2.5e1&color=green&count=3&note=x&author.name=Ann&author.user-id=7',
      ),
    )
    expect(args).toEqual({
      text: 'Hi',
      tags: ['a', 'b'],
      flag: true,
      ratio: -25,
      color: 'green',
      count: 3,
      note: 'x',
      author: { name: 'Ann', 'user-id': 7 },
    })
    expect(checkFunctionArgs(echo, args).ok).toBe(true)
  })

  it('gives false for a boolean that is not in the form, and the last value of a field', () => {
    expect(formArgs(echo, fields('flag=true&flag=false'))['flag']).toBe(false)
    expect(formArgs(echo, fields('flag=false&flag=true'))['flag']).toBe(true)
    expect(formArgs(echo, fields('text=a'))['flag']).toBe(false)
  })

  it('gives no boolean default in an object that the form does not have', () => {
    const schema: FunctionObjectSchema = {
      type: 'object',
      properties: {
        settings: {
          type: 'object',
          properties: { public: { type: 'boolean' }, name: { type: 'string' } },
          required: ['public'],
          additionalProperties: false,
        },
      },
      required: ['settings'],
      additionalProperties: false,
    }
    expect(formArgs(schema, fields(''))).toEqual({})
    expect(formArgs(schema, fields('settings.name=x'))).toEqual({
      settings: { name: 'x', public: false },
    })
  })

  it('keeps the text of a value that is not of its type, for the schema check', () => {
    const args = formArgs(echo, fields('count=1.5&ratio=1.&flag=yes&color=pink&text=1'))
    expect(args).toMatchObject({ count: '1.5', ratio: '1.', flag: 'yes', color: 'pink', text: '1' })
    expect(formArgs(echo, fields('count=01'))['count']).toBe('01')
    expect(formArgs(echo, fields('count=-0'))['count']).toBe(-0)
  })

  it('gives null for an empty nullable field, and no key for an empty optional field', () => {
    const args = formArgs(echo, fields('note=&count=&author.user-id=&text='))
    expect(args).toEqual({ note: null, author: {}, text: '', flag: false })
  })

  it('gives an integer for the text of an integer value of an enum', () => {
    const schema: FunctionObjectSchema = {
      type: 'object',
      properties: { size: { enum: [1, 2, 'big'] } },
      required: ['size'],
      additionalProperties: false,
    }
    expect(formArgs(schema, fields('size=2'))).toEqual({ size: 2 })
    expect(formArgs(schema, fields('size=big'))).toEqual({ size: 'big' })
    expect(formArgs(schema, fields('size=3'))).toEqual({ size: '3' })
  })

  it('drops the _veneer_ fields and the CSRF field of the host', () => {
    const args = formArgs(
      echo,
      fields('_veneer_return=/x&authenticity_token=t&text=a'),
      'authenticity_token',
    )
    expect(args).toEqual({ text: 'a', flag: false })
  })

  it('makes an unknown key of each name that the schema does not declare', () => {
    const args = formArgs(
      echo,
      fields('zeta=1&author.age=3&text.x=2&authenticity_token=t&__proto__=x&__proto__.admin=1'),
    )
    expect(Object.getPrototypeOf(args)).toBe(Object.prototype)
    expect(({} as Record<string, unknown>)['admin']).toBeUndefined()
    const checked = checkFunctionArgs(echo, args)
    expect(checked.ok ? {} : checked.fields).toMatchObject({
      zeta: ['is not allowed'],
      'author.age': ['is not allowed'],
      'text.x': ['is not allowed'],
      authenticity_token: ['is not allowed'],
      // A plain `__proto__:` in a literal sets the prototype, and then no key is compared.
      ['__proto__']: ['is not allowed'],
      '__proto__.admin': ['is not allowed'],
    })
  })
})

describe('formValues', () => {
  it('keeps the text of each field for the cookie: a list for a declared list, else the last text', () => {
    const values = formValues(
      echo,
      fields(
        '_veneer_return=/x&authenticity_token=t&tags=a&text=1&text=2&zeta=a&zeta=b&author.name=Ann',
      ),
      'authenticity_token',
    )
    expect(values).toEqual({ tags: ['a'], text: '2', zeta: 'b', 'author.name': 'Ann' })
    expect(Object.keys(values)).toEqual(['tags', 'text', 'zeta', 'author.name'])
  })

  it('leaves out each password field, at the last part of its name', () => {
    const values = formValues(
      echo,
      fields(
        'password=a&password-confirmation=b&current-password=c&new-password=d&user.password=e&text=1&passwords=f&passwordx=g&a.passwords=h',
      ),
    )
    expect(values).toEqual({ text: '1', passwords: 'f', passwordx: 'g', 'a.passwords': 'h' })
    expect(formArgs(echo, fields('password=a'))['password']).toBe('a')
  })

  it('keeps the field __proto__ as a key', () => {
    const values = formValues(echo, fields('__proto__=x'))
    expect(Object.getPrototypeOf(values)).toBe(Object.prototype)
    expect(Object.keys(values)).toEqual(['__proto__'])
  })
})

describe('returnPath', () => {
  it('keeps a path on this site', () => {
    for (const path of ['/', '/posts/1?tab=c&x=1', '/a%20b#top'])
      expect(returnPath(path)).toBe(path)
  })

  it('gives / for each other value', () => {
    for (const path of [
      undefined,
      '',
      'posts',
      '//evil.test',
      '/\\evil.test',
      'https://evil.test/',
      '/é',
      '/a b',
      '/a\tb',
      '/a\u007f',
    ])
      expect(returnPath(path), String(path)).toBe('/')
  })
})

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64url')

describe('the veneer-form cookie', () => {
  const state: FormState = {
    name: 'create-comment',
    error: { kind: 'invalid', fields: { 'post-id': ['must be an integer'] } },
    values: { 'post-id': 'abc', body: 'é/</script>', tags: ['a', 'b'] },
  }

  it('writes the state as base64url JSON, with no padding', () => {
    const json =
      '{"name":"create-comment","error":{"kind":"invalid","fields":{"post-id":["must be an integer"]}},"values":{"post-id":"abc","body":"é/</script>","tags":["a","b"]}}'
    expect(formCookie(state, { secure: false })).toBe(
      `veneer-form=${b64(json)}; Path=/; Max-Age=60; SameSite=Lax; HttpOnly`,
    )
    expect(formCookie(state, { secure: true })).toBe(
      `__Host-veneer-form=${b64(json)}; Path=/; Max-Age=60; SameSite=Lax; HttpOnly; Secure`,
    )
    expect(formCookie(state, { secure: false })).not.toContain('=;')
  })

  it('leaves out the values when the JSON has more than 3000 bytes', () => {
    const base = { name: 'nothing', error: { kind: 'failed' as const } }
    const fixed = JSON.stringify({ ...base, values: { v: '' } }).length
    const at = (bytes: number) => ({ ...base, values: { v: 'x'.repeat(bytes - fixed) } })
    const decoded = (cookie: string) =>
      JSON.parse(Buffer.from(cookie.split(';')[0]!.slice(12), 'base64url').toString('utf8'))
    expect(decoded(formCookie(at(3000), { secure: false }))).toEqual(at(3000))
    expect(decoded(formCookie(at(3001), { secure: false }))).toEqual(base)
    // The limit counts bytes: é is 2 bytes in UTF-8.
    const wide = { ...base, values: { v: 'é'.repeat(1490) } }
    expect(new TextEncoder().encode(JSON.stringify(wide)).length).toBeGreaterThan(3000)
    expect(decoded(formCookie(wide, { secure: false }))).toEqual(base)
  })

  it('reads the state back from a Cookie header', () => {
    const http = { secure: false }
    const value = formCookie(state, http).split(';')[0]!
    expect(readFormCookie(value, http)).toEqual(state)
    expect(readFormCookie(`a=1; ${value}; b=2`, http)).toEqual(state)
    expect(readFormCookie(`${value}; veneer-form=x`, http)).toEqual(state)
  })

  it('reads only the cookie of the scheme of the request', () => {
    const plain = formCookie(state, { secure: false }).split(';')[0]!
    const host = formCookie(state, { secure: true }).split(';')[0]!
    expect(readFormCookie(host, { secure: true })).toEqual(state)
    expect(readFormCookie(`${plain}; ${host}`, { secure: true })).toEqual(state)
    expect(readFormCookie(plain, { secure: true })).toBeUndefined()
    expect(readFormCookie(host, { secure: false })).toBeUndefined()
  })

  it('gives undefined for a missing or bad cookie', () => {
    const json = (value: unknown) => `veneer-form=${b64(JSON.stringify(value))}`
    for (const header of [
      undefined,
      null,
      '',
      'a=1',
      'veneer-form=',
      'veneer-form=%%%',
      `veneer-form=${b64('{"name":"nothing","error":{"kind":"failed"}}')}=`,
      `veneer-form="${b64('{"name":"nothing","error":{"kind":"failed"}}')}"`,
      `veneer-form=${b64('not json')}`,
      `veneer-form=${Buffer.from([0xff, 0xfe]).toString('base64url')}`,
      json({ name: 'nothing', error: { kind: 'failed' }, extra: 1 }),
      json({ name: 'Nothing', error: { kind: 'failed' } }),
      json({ name: 'nothing', error: { kind: 'invalid', fields: { a: [1] } } }),
      json({ name: 'nothing', error: { kind: 'failed' }, values: { a: 1 } }),
    ])
      expect(readFormCookie(header, { secure: false }), String(header)).toBeUndefined()
  })

  it('has the value that deletes the cookie', () => {
    expect(FORM_COOKIE_DELETE).toBe('veneer-form=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly')
    expect(FORM_COOKIE_SECURE).toBe('__Host-veneer-form')
    expect(FORM_COOKIE_DELETE_SECURE).toBe(
      '__Host-veneer-form=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly; Secure',
    )
  })

  it('is in the fetch entry too', () => {
    expect(fetchEntry.formArgs).toBe(formArgs)
    expect(fetchEntry.formValues).toBe(formValues)
    expect(fetchEntry.parseFormBody).toBe(parseFormBody)
    expect(fetchEntry.readFormCookie).toBe(readFormCookie)
    expect(fetchEntry.formCookie).toBe(formCookie)
    expect(fetchEntry.returnPath).toBe(returnPath)
    expect(fetchEntry.FORM_CONTENT_TYPE).toBe(FORM_CONTENT_TYPE)
    expect(fetchEntry.FORM_COOKIE_DELETE).toBe(FORM_COOKIE_DELETE)
    expect(fetchEntry.FORM_COOKIE_DELETE_SECURE).toBe(FORM_COOKIE_DELETE_SECURE)
  })
})
