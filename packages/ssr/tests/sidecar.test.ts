import { afterEach, describe, expect, it, vi } from 'vitest'
import { connect, type AddressInfo } from 'node:net'
import { createServer, type Server } from 'node:http'
import {
  createSidecar,
  createSidecarHandler,
  islandMarkup,
  IslandNotFoundError,
  type Render,
  type RenderIsland,
  type SidecarOptions,
} from '@veneer-ts/ssr'

let server: Server | undefined
afterEach(() => new Promise<void>(done => (server ? server.close(() => done()) : done())))

async function start(render: Render, maxBodyBytes?: number): Promise<string> {
  return listen(maxBodyBytes ? { render, maxBodyBytes } : { render })
}

async function listen(options: SidecarOptions): Promise<string> {
  server = createSidecar(options)
  await new Promise<void>(done => server!.listen(0, '127.0.0.1', done))
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`
}

const echo: Render = async request => ({
  status: 200,
  head: '<title>T</title>',
  body: `<p>${request.url}</p>`,
  headers: {},
  state: { url: request.url, props: request.props },
})

const post = (base: string, body: string, path = '/render') =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })

// An island renderer with one island. It shows the request in the body.
const islands: RenderIsland = async ({ name, props, headers }) => {
  if (name === 'Broken') throw new Error('secret detail')
  if (name !== 'Card') throw new IslandNotFoundError(name)
  const body = `<p>${String(props['title'])} ${headers['accept-language'] ?? ''}</p>`
  return { status: 200, html: islandMarkup({ name, props, body }) }
}

describe('createSidecar', () => {
  it('renders a request that a host posts to /render', async () => {
    const base = await start(echo)
    const response = await post(base, JSON.stringify({ url: '/a', props: { n: 1 } }))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await response.json()).toEqual({
      status: 200,
      head: '<title>T</title>',
      body: '<p>/a</p>',
      headers: {},
      state: { url: '/a', props: { n: 1 } },
    })
  })

  it('answers 400 with the reason for a request that is not valid', async () => {
    const base = await start(echo)
    const bad = await post(base, JSON.stringify({ url: 'https://evil.example/' }))
    expect(bad.status).toBe(400)
    expect((await bad.json()).error).toMatch(/url must be a path/)
    const notJson = await post(base, '{nope')
    expect(notJson.status).toBe(400)
    expect((await notJson.json()).error).toBe('the body is not JSON')
  })

  it('answers 413 for a body over the limit', async () => {
    const base = await start(echo, 64)
    const response = await post(
      base,
      JSON.stringify({ url: '/', props: { text: 'x'.repeat(200) } }),
    )
    expect(response.status).toBe(413)
  })

  it('answers 500 when the render fails, and does not show the error', async () => {
    const errors: unknown[] = []
    server = createSidecar({
      render: async () => {
        throw new Error('secret detail')
      },
      onError: error => errors.push(error),
    })
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done))
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`
    const response = await post(base, JSON.stringify({ url: '/' }))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'the render failed' })
    expect(errors).toHaveLength(1)
  })

  it('answers GET /health, and 404 for other paths', async () => {
    const base = await start(echo)
    expect(await (await fetch(`${base}/health`)).text()).toBe('ok')
    expect((await fetch(`${base}/other`)).status).toBe(404)
    expect((await fetch(`${base}/render`)).status).toBe(405)
  })
})

describe('createSidecar: POST /island', () => {
  it('renders an island that a host posts, with the full markup', async () => {
    const base = await listen({ render: echo, renderIsland: islands })
    const response = await post(
      base,
      JSON.stringify({
        name: 'Card',
        props: { title: 'Hi' },
        headers: { 'Accept-Language': 'fr' },
      }),
      '/island',
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await response.json()).toEqual({
      status: 200,
      html: islandMarkup({ name: 'Card', props: { title: 'Hi' }, body: '<p>Hi fr</p>' }),
    })
  })

  it('answers 400 for a bad request, and 404 for an unknown island', async () => {
    const base = await listen({ render: echo, renderIsland: islands })
    const notJson = await post(base, '{nope', '/island')
    expect(notJson.status).toBe(400)
    expect(await notJson.json()).toEqual({ error: 'the body is not JSON' })
    const badName = await post(base, JSON.stringify({ name: '<x>', props: {} }), '/island')
    expect(badName.status).toBe(400)
    expect((await badName.json()).error).toMatch(/name must match/)
    for (const name of [['Card'], 7]) {
      const notString = await post(base, JSON.stringify({ name, props: {} }), '/island')
      expect(notString.status).toBe(400)
      expect((await notString.json()).error).toMatch(/name must match/)
    }
    const badProps = await post(base, JSON.stringify({ name: 'Card', props: [1] }), '/island')
    expect(badProps.status).toBe(400)
    expect((await badProps.json()).error).toMatch(/props must be an object/)
    const unknown = await post(base, JSON.stringify({ name: 'Nope', props: {} }), '/island')
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toEqual({ error: 'no island Nope' })
  })

  it('answers 500 when the render fails, and does not show the error', async () => {
    const errors: unknown[] = []
    const base = await listen({
      render: echo,
      renderIsland: islands,
      onError: error => errors.push(error),
    })
    const response = await post(base, JSON.stringify({ name: 'Broken', props: {} }), '/island')
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'the render failed' })
    expect(errors).toHaveLength(1)
  })

  it('answers 413 for a body over the limit, and 405 for a GET', async () => {
    const base = await listen({ render: echo, renderIsland: islands, maxBodyBytes: 64 })
    const big = await post(
      base,
      JSON.stringify({ name: 'Card', props: { text: 'x'.repeat(200) } }),
      '/island',
    )
    expect(big.status).toBe(413)
    expect((await fetch(`${base}/island`)).status).toBe(405)
  })

  it('answers 404 for /island when the sidecar has no island renderer', async () => {
    const base = await start(echo)
    const response = await post(base, JSON.stringify({ name: 'Card', props: {} }), '/island')
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'not found' })
  })
})

describe('createSidecarHandler', () => {
  it('is the request handler of the sidecar, for a host that gives (req, res), such as a Vercel function', async () => {
    server = createServer(createSidecarHandler({ render: echo }))
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const response = await post(base, JSON.stringify({ url: '/b', props: {} }))
    expect(response.status).toBe(200)
    expect((await response.json()).body).toBe('<p>/b</p>')
    expect(await (await fetch(`${base}/health`)).text()).toBe('ok')
  })

  // The listener of `createServer` drops the promise of the handler, so a rejection is an
  // unhandled rejection: it stops the Node process, and each request of the sidecar with it.
  it('does not reject when the client disconnects before the end of the body', async () => {
    const handler = createSidecarHandler({ render: echo })
    let handled: Promise<void> | undefined
    server = createServer((request, response) => {
      handled = handler(request, response)
    })
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done))
    const socket = connect((server.address() as AddressInfo).port, '127.0.0.1')
    socket.write('POST /render HTTP/1.1\r\nhost: sidecar\r\ncontent-length: 100\r\n\r\n{"url"')
    await vi.waitFor(() => expect(handled).toBeDefined())
    socket.destroy()
    await expect(handled).resolves.toBeUndefined()
  })
})
