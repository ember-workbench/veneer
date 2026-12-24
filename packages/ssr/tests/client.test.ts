import { afterEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import {
  createSidecar,
  createSidecarClient,
  createVeneerHost,
  DEFAULT_SIDECAR_URL,
  islandMarkup,
  IslandNotFoundError,
  isRendererUnavailable,
  RendererUnavailableError,
  RenderRefusedError,
  type Render,
  type RenderIsland,
} from '@veneer-ts/ssr'

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      server =>
        new Promise<void>(done => {
          server.closeAllConnections()
          server.close(() => done())
        }),
    ),
  )
})

async function listen(server: Server): Promise<string> {
  servers.push(server)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

/** A URL where no server listens: the connection is refused. */
async function closedUrl(): Promise<string> {
  const server = createServer()
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  await new Promise<void>(done => server.close(() => done()))
  return `http://127.0.0.1:${port}`
}

interface Seen {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: string
}

/** A sidecar that answers each request with `answer`, and keeps each request. */
async function fakeSidecar(
  answer: (response: ServerResponse) => void,
): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => (body += chunk.toString()))
    request.on('end', () => {
      seen.push({
        method: request.method ?? '',
        url: request.url ?? '',
        headers: request.headers,
        body,
      })
      answer(response)
    })
  })
  return { url: await listen(server), seen }
}

const json = (status: number, value: unknown) => (response: ServerResponse) => {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(typeof value === 'string' ? value : JSON.stringify(value))
}

const page = {
  status: 200,
  head: '<title>T</title>',
  body: '<p>/a</p>',
  headers: {},
  state: { url: '/a', props: { n: 1 } },
}

const echo: Render = async request => ({
  status: 200,
  head: '<title>T</title>',
  body: `<p>${request.url} ${request.headers['accept-language'] ?? ''}</p>`,
  headers: { 'x-rendered-by': 'veneer' },
  state: { url: request.url, props: request.props },
})

const card: RenderIsland = async ({ name, props }) => {
  if (name !== 'Card') throw new IslandNotFoundError(name)
  return {
    status: 200,
    html: islandMarkup({ name, props, body: `<p>${String(props['title'])}</p>` }),
  }
}

/** The error that `promise` rejects with. */
async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise
  } catch (error) {
    if (error instanceof Error) return error
    throw new Error(`not an Error: ${String(error)}`, { cause: error })
  }
  throw new Error('the promise did not reject')
}

describe('createSidecarClient with an in-process sidecar', () => {
  it('renders a page with POST /render', async () => {
    const url = await listen(createSidecar({ render: echo }))
    const { render } = createSidecarClient({ url })
    const result = await render({
      url: '/posts/1?tab=x',
      headers: { 'accept-language': 'fr' },
      props: { post: { title: 'Hi' } },
    })
    expect(result).toEqual({
      status: 200,
      head: '<title>T</title>',
      body: '<p>/posts/1?tab=x fr</p>',
      headers: { 'x-rendered-by': 'veneer' },
      state: { url: '/posts/1?tab=x', props: { post: { title: 'Hi' } } },
    })
  })

  it('renders an island with POST /island', async () => {
    const url = await listen(createSidecar({ render: echo, renderIsland: card }))
    const { renderIsland } = createSidecarClient({ url })
    const result = await renderIsland({ name: 'Card', props: { title: 'Hi' }, headers: {} })
    expect(result).toEqual({
      status: 200,
      html: islandMarkup({ name: 'Card', props: { title: 'Hi' }, body: '<p>Hi</p>' }),
    })
  })

  it('gives a 4xx of the sidecar as a RenderRefusedError, with the message of the sidecar', async () => {
    const url = await listen(createSidecar({ render: echo, renderIsland: card }))
    const client = createSidecarClient({ url })
    const bad = await rejection(client.render({ url: '//evil.example/x', headers: {}, props: {} }))
    expect(bad).toBeInstanceOf(RenderRefusedError)
    expect(bad.message).toBe('url must be a path on this site, for example "/posts/1"')
    expect((bad as RenderRefusedError).sidecarStatus).toBe(400)
    expect(isRendererUnavailable(bad)).toBe(false)
    const unknown = await rejection(client.renderIsland({ name: 'Nope', props: {}, headers: {} }))
    expect(unknown).toBeInstanceOf(RenderRefusedError)
    expect(unknown.message).toBe('no island Nope')
    expect((unknown as RenderRefusedError).sidecarStatus).toBe(404)
  })

  it('does not give the status to an Express error handler: the error has no status field', async () => {
    const url = await listen(createSidecar({ render: echo }))
    const error = await rejection(
      createSidecarClient({ url }).renderIsland({ name: 'Card', props: {}, headers: {} }),
    )
    expect(error).toBeInstanceOf(RenderRefusedError)
    expect('status' in error).toBe(false)
    expect('statusCode' in error).toBe(false)
  })

  it('gives a 500 of the sidecar as a RendererUnavailableError', async () => {
    const url = await listen(
      createSidecar({
        render: async () => {
          throw new Error('secret detail')
        },
        onError: () => {},
      }),
    )
    const error = await rejection(
      createSidecarClient({ url }).render({ url: '/', headers: {}, props: {} }),
    )
    expect(error).toBeInstanceOf(RendererUnavailableError)
    expect(error.message).toBe('the sidecar answered 500: the render failed')
    expect(isRendererUnavailable(error)).toBe(true)
  })

  it('answers true to healthy() when GET /health answers 200, and false when it cannot connect', async () => {
    const url = await listen(createSidecar({ render: echo }))
    expect(await createSidecarClient({ url }).healthy()).toBe(true)
    expect(await createSidecarClient({ url: await closedUrl() }).healthy()).toBe(false)
  })
})

describe('createSidecarClient: the request', () => {
  it('posts the request as JSON to the path of the sidecar URL', async () => {
    const sidecar = await fakeSidecar(json(200, page))
    const { render } = createSidecarClient({ url: `${sidecar.url}/` })
    await render({ url: '/a', headers: { 'accept-language': 'en' }, props: { n: 1 } })
    expect(sidecar.seen).toHaveLength(1)
    const [request] = sidecar.seen
    expect(request!.method).toBe('POST')
    expect(request!.url).toBe('/render')
    expect(request!.headers['content-type']).toBe('application/json')
    expect(request!.headers['accept']).toBe('application/json')
    expect(JSON.parse(request!.body)).toEqual({
      url: '/a',
      headers: { 'accept-language': 'en' },
      props: { n: 1 },
    })
  })

  it('posts an island request to /island', async () => {
    const sidecar = await fakeSidecar(json(200, { status: 200, html: '<div>x</div>' }))
    const { renderIsland } = createSidecarClient({ url: sidecar.url })
    const result = await renderIsland({ name: 'Card', props: { a: 1 }, headers: { x: 'y' } })
    expect(result).toEqual({ status: 200, html: '<div>x</div>' })
    expect(sidecar.seen[0]!.url).toBe('/island')
    expect(JSON.parse(sidecar.seen[0]!.body)).toEqual({
      name: 'Card',
      props: { a: 1 },
      headers: { x: 'y' },
    })
  })

  it('refuses a bad island name and props that are not an object, and sends no request', async () => {
    const sidecar = await fakeSidecar(json(200, { status: 200, html: '' }))
    const { renderIsland } = createSidecarClient({ url: sidecar.url })
    await expect(renderIsland({ name: '<x>', props: {}, headers: {} })).rejects.toThrow(TypeError)
    await expect(
      renderIsland({ name: 'Card', props: [1] as unknown as Record<string, unknown>, headers: {} }),
    ).rejects.toThrow('props must be an object')
    expect(sidecar.seen).toEqual([])
  })

  it('uses the fetch of the options', async () => {
    const urls: string[] = []
    const fetch: typeof globalThis.fetch = async input => {
      urls.push(String(input))
      return Response.json(page)
    }
    const { render } = createSidecarClient({ url: 'http://sidecar.internal:4300', fetch })
    expect(await render({ url: '/a', headers: {}, props: {} })).toEqual(page)
    expect(urls).toEqual(['http://sidecar.internal:4300/render'])
  })

  it('has the URL of Rails and Django as the default', async () => {
    expect(DEFAULT_SIDECAR_URL).toBe('http://127.0.0.1:4300')
    const urls: string[] = []
    const fetch: typeof globalThis.fetch = async input => {
      urls.push(String(input))
      return Response.json(page)
    }
    await createSidecarClient({ fetch }).render({ url: '/a', headers: {}, props: {} })
    expect(urls).toEqual(['http://127.0.0.1:4300/render'])
  })

  it('refuses a URL that is not http or https', () => {
    expect(() => createSidecarClient({ url: 'ftp://127.0.0.1' })).toThrow(TypeError)
    expect(() => createSidecarClient({ url: 'not a url' })).toThrow(TypeError)
  })
})

describe('createSidecarClient: an answer that is not a render', () => {
  it('gives a RendererUnavailableError when the connection is refused', async () => {
    const url = await closedUrl()
    const error = await rejection(
      createSidecarClient({ url }).render({ url: '/', headers: {}, props: {} }),
    )
    expect(error).toBeInstanceOf(RendererUnavailableError)
    expect(error.message).toMatch(
      new RegExp(`^the sidecar at ${url} is not available: .*ECONNREFUSED`),
    )
  })

  it('gives a RendererUnavailableError when the sidecar does not answer in the time limit', async () => {
    // The fake sidecar answers after the time limit of the client.
    const sidecar = await fakeSidecar(response => setTimeout(() => json(200, page)(response), 500))
    const client = createSidecarClient({ url: sidecar.url, timeout: 50 })
    const error = await rejection(client.render({ url: '/', headers: {}, props: {} }))
    expect(error).toBeInstanceOf(RendererUnavailableError)
    expect(error.message).toBe(`the sidecar at ${sidecar.url} did not answer in 50 ms`)
  })

  it('gives a RendererUnavailableError for a 5xx, with the text of the answer', async () => {
    const sidecar = await fakeSidecar(response => {
      response.writeHead(503)
      response.end('down for a moment')
    })
    const error = await rejection(
      createSidecarClient({ url: sidecar.url }).render({ url: '/', headers: {}, props: {} }),
    )
    expect(error).toBeInstanceOf(RendererUnavailableError)
    expect(error.message).toBe('the sidecar answered 503: down for a moment')
  })

  it('tells only the status for an answer with no body, and does not refuse a 3xx', async () => {
    for (const status of [300, 500]) {
      const client = createSidecarClient({ fetch: async () => new Response('', { status }) })
      const error = await client.render({ url: '/', headers: {}, props: {} }).catch(e => e)
      expect(error).toBeInstanceOf(RendererUnavailableError)
      expect(error.message).toBe(`the sidecar answered ${status}`)
    }
  })

  it('keeps the cause of a body that is not JSON', async () => {
    const client = createSidecarClient({ fetch: async () => new Response('{') })
    const error = await client.render({ url: '/', headers: {}, props: {} }).catch(e => e)
    expect(error.cause).toBeInstanceOf(SyntaxError)
  })

  it('gives a RenderRefusedError with the status for a 4xx with no JSON message', async () => {
    const sidecar = await fakeSidecar(response => {
      response.writeHead(413)
      response.end()
    })
    const error = await rejection(
      createSidecarClient({ url: sidecar.url }).render({ url: '/', headers: {}, props: {} }),
    )
    expect(error).toBeInstanceOf(RenderRefusedError)
    expect(error.message).toBe('the sidecar answered 413')
  })

  it('gives a RendererUnavailableError for a body that is not JSON', async () => {
    const sidecar = await fakeSidecar(json(200, '{nope'))
    const error = await rejection(
      createSidecarClient({ url: sidecar.url }).render({ url: '/', headers: {}, props: {} }),
    )
    expect(error).toBeInstanceOf(RendererUnavailableError)
    expect(error.message).toBe('the sidecar sent a body that is not JSON')
  })

  it('names the first field of a result that does not keep the contract', async () => {
    const bad: [string, unknown][] = [
      ['result', [page]],
      ['status', { ...page, status: '200' }],
      ['head', { ...page, head: null }],
      ['body', { ...page, body: 1 }],
      ['headers', { ...page, headers: { a: 1 } }],
      ['headers', { ...page, headers: ['a'] }],
      ['state', { ...page, state: { url: '/' } }],
      ['state', { ...page, state: { url: 1, props: {} } }],
    ]
    for (const [field, value] of bad) {
      const sidecar = await fakeSidecar(json(200, value))
      const error = await rejection(
        createSidecarClient({ url: sidecar.url }).render({ url: '/', headers: {}, props: {} }),
      )
      expect(error).toBeInstanceOf(RendererUnavailableError)
      expect(error.message).toBe(
        `the sidecar sent a result that does not keep the contract: ${field}`,
      )
    }
  })

  it('writes the header names of the result in lower case', async () => {
    const sidecar = await fakeSidecar(json(200, { ...page, headers: { 'X-Rendered-By': 'v' } }))
    const result = await createSidecarClient({ url: sidecar.url }).render({
      url: '/',
      headers: {},
      props: {},
    })
    expect(result.headers).toEqual({ 'x-rendered-by': 'v' })
  })

  it('names the first field of an island result that does not keep the contract', async () => {
    const bad: [string, unknown][] = [
      ['result', ['x']],
      ['status', { status: 201, html: '' }],
      ['html', { status: 200 }],
    ]
    for (const [field, value] of bad) {
      const sidecar = await fakeSidecar(json(200, value))
      const error = await rejection(
        createSidecarClient({ url: sidecar.url }).renderIsland({
          name: 'Card',
          props: {},
          headers: {},
        }),
      )
      expect(error).toBeInstanceOf(RendererUnavailableError)
      expect(error.message).toBe(
        `the sidecar sent an island that does not keep the contract: ${field}`,
      )
    }
  })
})

const TOKEN = 'client-test-token-0123456789abcdef'
const NO_TOKEN =
  'the sidecar answered 401: the client has no token. Give the client the token of the sidecar.'
const BAD_TOKEN =
  'the sidecar answered 401: the token of the client is incorrect. Give the client the token of the sidecar.'

describe('createSidecarClient: the token', () => {
  it('sends the token in the Authorization header of each request', async () => {
    const sidecar = await fakeSidecar(response => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify(sidecar.seen.at(-1)!.url === '/island' ? { status: 200, html: '' } : page),
      )
    })
    const client = createSidecarClient({ url: sidecar.url, token: TOKEN })
    await client.render({ url: '/a', headers: {}, props: {} })
    await client.renderIsland({ name: 'Card', props: {}, headers: {} })
    expect(await client.healthy()).toBe(true)
    expect(sidecar.seen.map(request => [request.url, request.headers['authorization']])).toEqual([
      ['/render', `Bearer ${TOKEN}`],
      ['/island', `Bearer ${TOKEN}`],
      ['/health', `Bearer ${TOKEN}`],
    ])
  })

  it('sends no Authorization header with no token or an empty token', async () => {
    const sidecar = await fakeSidecar(json(200, page))
    await createSidecarClient({ url: sidecar.url }).render({ url: '/a', headers: {}, props: {} })
    await createSidecarClient({ url: sidecar.url, token: '' }).render({
      url: '/a',
      headers: {},
      props: {},
    })
    expect(sidecar.seen.map(request => request.headers['authorization'])).toEqual([
      undefined,
      undefined,
    ])
  })

  it('renders a page and an island with a sidecar that needs the token', async () => {
    const url = await listen(createSidecar({ render: echo, renderIsland: card, token: TOKEN }))
    const client = createSidecarClient({ url, token: TOKEN })
    expect((await client.render({ url: '/a', headers: {}, props: {} })).body).toBe('<p>/a </p>')
    expect(
      (await client.renderIsland({ name: 'Card', props: { title: 'Hi' }, headers: {} })).html,
    ).toBe(islandMarkup({ name: 'Card', props: { title: 'Hi' }, body: '<p>Hi</p>' }))
  })

  it('gives a 401 as a RenderRefusedError that tells that the client has no token', async () => {
    const url = await listen(createSidecar({ render: echo, renderIsland: card, token: TOKEN }))
    const client = createSidecarClient({ url })
    for (const call of [
      client.render({ url: '/a', headers: {}, props: {} }),
      client.renderIsland({ name: 'Card', props: {}, headers: {} }),
    ]) {
      const error = await rejection(call)
      expect(error).toBeInstanceOf(RenderRefusedError)
      expect(error.message).toBe(NO_TOKEN)
      expect((error as RenderRefusedError).sidecarStatus).toBe(401)
      expect(isRendererUnavailable(error)).toBe(false)
    }
  })

  it('gives a 401 as a RenderRefusedError that tells that the token is incorrect, with no token in it', async () => {
    const url = await listen(createSidecar({ render: echo, renderIsland: card, token: TOKEN }))
    const wrong = 'a-wrong-client-token-0123456789abcdef'
    const client = createSidecarClient({ url, token: wrong })
    for (const call of [
      client.render({ url: '/a', headers: {}, props: {} }),
      client.renderIsland({ name: 'Card', props: {}, headers: {} }),
    ]) {
      const error = await rejection(call)
      expect(error).toBeInstanceOf(RenderRefusedError)
      expect(error.message).toBe(BAD_TOKEN)
      expect((error as RenderRefusedError).sidecarStatus).toBe(401)
      expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(wrong)
    }
  })

  it('does not put the token in the message of an error or of a warning of the fallback', async () => {
    const down = createSidecarClient({ url: await closedUrl(), token: TOKEN })
    const slow = await fakeSidecar(response => setTimeout(() => json(200, page)(response), 500))
    const failed = await fakeSidecar(json(500, { error: 'the render failed' }))
    const errors = [
      await rejection(down.render({ url: '/', headers: {}, props: {} })),
      await rejection(
        createSidecarClient({ url: slow.url, timeout: 50, token: TOKEN }).render({
          url: '/',
          headers: {},
          props: {},
        }),
      ),
      await rejection(
        createSidecarClient({ url: failed.url, token: TOKEN }).render({
          url: '/',
          headers: {},
          props: {},
        }),
      ),
    ]
    for (const error of errors) {
      expect(error).toBeInstanceOf(RendererUnavailableError)
      expect(`${error.message} ${String(error.cause)} ${error.stack}`).not.toContain(TOKEN)
    }
    const warnings: string[] = []
    const host = createVeneerHost({
      ...down,
      logger: { warn: message => void warnings.push(message) },
    })
    await host.page({ url: '/', headers: {} })
    await host.island({ name: 'Card', headers: {} })
    expect(warnings).toHaveLength(2)
    for (const warning of warnings) expect(warning).not.toContain(TOKEN)
  })

  it('refuses a token with a character that is not visible ASCII, and does not show the token', () => {
    for (const token of [`${TOKEN} x`, `${TOKEN}\n`, `${TOKEN}é`, 7 as unknown as string]) {
      let error: unknown
      try {
        createSidecarClient({ token })
      } catch (caught) {
        error = caught
      }
      expect(error).toBeInstanceOf(TypeError)
      expect((error as Error).message).toBe(
        'the token must be a string of visible ASCII characters, with no space',
      )
    }
  })
})

// The built CLI (`pnpm build` runs before the unit tests in `pnpm gate`), as in cli.test.ts.
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const blogApp = fileURLToPath(new URL('./fixtures/blog-app.mjs', import.meta.url))
let child: ChildProcess | undefined
afterEach(() => {
  child?.kill('SIGTERM')
  child = undefined
})

function startCli(env: Record<string, string> = {}): Promise<string> {
  if (!existsSync(cli)) throw new Error(`${cli} is missing: run pnpm build first`)
  child = spawn(process.execPath, [cli, blogApp, '--port', '0'], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return new Promise((resolve, reject) => {
    let out = ''
    child!.stdout!.on('data', (chunk: Buffer) => {
      out += chunk.toString()
      const match = /listening on (http:\/\/\S+)/.exec(out)
      if (match) resolve(match[1]!)
    })
    child!.stderr!.on('data', (chunk: Buffer) => (out += chunk.toString()))
    child!.on('exit', code => reject(new Error(`exit ${code}: ${out}`)))
  })
}

describe('createSidecarClient with the veneer-sidecar CLI', () => {
  it('renders the blog app and its island, and gives the errors of the contract', async () => {
    const client = createSidecarClient({ url: await startCli(), timeout: 10_000 })
    expect(await client.healthy()).toBe(true)

    const props = { post: { title: 'From Node', tags: ['a', 'b'] } }
    const result = await client.render({ url: '/posts/3', headers: {}, props })
    expect(result).toEqual({
      status: 200,
      head: '',
      body: '<main><article><h1>From Node</h1><ul class="tags"><li>a</li><li>b</li></ul></article></main>',
      headers: {},
      state: { url: '/posts/3', props },
    })
    expect((await client.render({ url: '/nothing/here', headers: {}, props: {} })).status).toBe(404)

    const island = await client.renderIsland({ name: 'PostCard', props, headers: {} })
    expect(island.html).toBe(
      islandMarkup({
        name: 'PostCard',
        props,
        body: '<article class="post-card"><h2>From Node</h2><ul class="tags"><li>a</li><li>b</li></ul></article>',
      }),
    )

    const unknown = await rejection(client.renderIsland({ name: 'Nope', props: {}, headers: {} }))
    expect(unknown).toBeInstanceOf(RenderRefusedError)
    expect(unknown.message).toBe('no island Nope')
    const broken = await rejection(client.render({ url: '/broken', headers: {}, props: {} }))
    expect(broken).toBeInstanceOf(RendererUnavailableError)
    expect(broken.message).toBe('the sidecar answered 500: the render failed')
  }, 20_000)

  it('renders with the token of a sidecar that needs it, and refuses no token and a bad token', async () => {
    const url = await startCli({ VENEER_SIDECAR_TOKEN: TOKEN })
    const props = { post: { title: 'From Node', tags: ['a'] } }
    const client = createSidecarClient({ url, timeout: 10_000, token: TOKEN })
    expect((await client.render({ url: '/posts/3', headers: {}, props })).status).toBe(200)
    expect((await client.renderIsland({ name: 'PostCard', props, headers: {} })).html).toMatch(
      /^<div data-veneer-island="PostCard">/,
    )
    for (const [token, message] of [
      [undefined, NO_TOKEN],
      ['a-wrong-client-token-0123456789abcdef', BAD_TOKEN],
    ] as const) {
      const other = createSidecarClient({ url, timeout: 10_000, ...(token ? { token } : {}) })
      // Start each call only when it is awaited: a call that is refused before its await has no
      // handler, and Vitest reports it as an unhandled rejection.
      for (const call of [
        () => other.render({ url: '/posts/3', headers: {}, props }),
        () => other.renderIsland({ name: 'PostCard', props, headers: {} }),
      ]) {
        const error = await rejection(call())
        expect(error).toBeInstanceOf(RenderRefusedError)
        expect(error.message).toBe(message)
      }
    }
  }, 20_000)
})
