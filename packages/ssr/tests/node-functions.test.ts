import { describe, expect, it } from 'vitest'
import { Readable } from 'node:stream'
import type { ServerResponse } from 'node:http'
import { functionsMiddleware, nodeFunctionRequest, type NodeFunctionMessage } from '@veneer-ts/ssr'

/** A Node request with a body, as `node:http`, Connect or Express gives it. */
const message = (parts: object, body: Readable = Readable.from([])): NodeFunctionMessage =>
  Object.assign(body, { method: 'POST', url: '/', headers: {}, socket: {} }, parts) as never

describe('nodeFunctionRequest', () => {
  it('copies each header, with each value of a header that has a list', () => {
    const headers = { 'x-list': ['a', 'b'], 'x-text': 'c', 'x-none': undefined }
    const request = nodeFunctionRequest(message({ headers }), 'http://app.test/')
    expect([...request.headers]).toEqual([
      ['x-list', 'a, b'],
      ['x-text', 'c'],
    ])
  })

  it('gives the bytes of the body, and the error of a body that stops', async () => {
    const good = message({}, Readable.from([Buffer.from('a'), Buffer.from('b')]))
    expect(await nodeFunctionRequest(good, 'http://app.test/').text()).toBe('ab')
    const body = new Readable({ read() {} })
    const text = nodeFunctionRequest(message({}, body), 'http://app.test/').text()
    body.push('a')
    body.destroy(new Error('aborted'))
    await expect(text).rejects.toThrow('aborted')
  })
})

describe('functionsMiddleware: the URL of the request', () => {
  const urlOf = async (parts: object): Promise<string> => {
    let url = ''
    const middleware = functionsMiddleware(async request => {
      url = request.url
      return new Response('')
    })
    const response = { writeHead() {}, end() {} } as unknown as ServerResponse
    middleware(message({ url: '/_veneer/fn/f?a=1', ...parts }), response, () => {})
    return url
  }

  it('has the scheme of the socket, or the protocol of Express', async () => {
    const headers = { host: 'app.test' }
    expect(await urlOf({ headers })).toBe('http://app.test/_veneer/fn/f?a=1')
    expect(await urlOf({ headers, socket: { encrypted: true } })).toBe(
      'https://app.test/_veneer/fn/f?a=1',
    )
    // Express reads X-Forwarded-Proto with `trust proxy`.
    expect(await urlOf({ headers, protocol: 'https' })).toBe('https://app.test/_veneer/fn/f?a=1')
  })

  it('has the path before a mount point, and a host that no Origin has when there is none', async () => {
    expect(await urlOf({ originalUrl: '/base/_veneer/fn/f' })).toBe(
      'http://host.invalid/base/_veneer/fn/f',
    )
  })
})
