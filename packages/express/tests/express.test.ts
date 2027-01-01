import { describe, expect, it } from 'vitest'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import express, { type ErrorRequestHandler } from 'express'
import {
  ANSWER_CASE,
  hostPage,
  hostSuite,
  ISLAND_PROPS,
  PAGE_PROPS,
  type HostApp,
} from '../../ssr/tests/host/suite'
import { FORM_COOKIE_DELETE, RenderRefusedError } from '@veneer-ts/ssr'
import * as fixtureFunctions from '../../ssr/tests/functions/fixture-functions'
import { functionSuite, httpPost } from '../../ssr/tests/functions/suite'
import { createVeneer, type ExpressVeneer } from '@veneer-ts/express'

/** The host app of the suite on a real Express server on port 0. Fetch sends the requests. */
async function start(veneer: ExpressVeneer): Promise<HostApp & { url: string }> {
  const app = express()
  // `req.protocol` reads X-Forwarded-Proto from a trusted proxy: `getHttps` uses it.
  app.set('trust proxy', 'loopback')
  app.get('/islands/:name', async (req, res) => {
    const island = await veneer.island(req, req.params.name, ISLAND_PROPS)
    res.type('html').send(`<section>${island}</section>`)
  })
  app.get('/form', async (req, res) => {
    await veneer.render(req, res, PAGE_PROPS, { status: 422 })
  })
  app.get('/{*path}', async (req, res) => {
    // A cookie of the app, set before the render.
    if (req.get('x-app-cookie')) res.cookie('sid', '1')
    const page = hostPage(req.get(ANSWER_CASE), PAGE_PROPS)
    await veneer.render(req, res, page.props, { status: page.status })
  })
  const caught: ErrorRequestHandler = (error: Error, _req, res, _next) => {
    res.status(500).type('text').send(`caught ${error.name}: ${error.message}`)
  }
  app.use(caught)

  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    url,
    get: (path, headers) => fetchPage(url, path, headers),
    getHttps: (path, headers) => fetchPage(url, path, { ...headers, 'x-forwarded-proto': 'https' }),
    close: () =>
      new Promise<void>(done => {
        server.closeAllConnections()
        server.close(() => done())
      }),
  }
}

hostSuite('Express', async options => start(createVeneer(options)))

describe('createVeneer (Express)', () => {
  it('keeps a cookie of the app when it deletes the veneer-form cookie', async () => {
    const render = async () => ({
      status: 200,
      head: '',
      body: '<p>Hi</p>',
      headers: {},
      state: { url: '/', props: {} },
    })
    const app = await start(createVeneer({ render }))
    try {
      const response = await fetch(`${app.url}/`, {
        headers: { cookie: 'veneer-form=bad', 'x-app-cookie': '1' },
      })
      expect(response.headers.getSetCookie()).toEqual(['sid=1; Path=/', FORM_COOKIE_DELETE])
    } finally {
      await app.close()
    }
  })

  // Node sends no body for a HEAD request, whatever the adapter does, so the test does not read
  // the body. The length is the length of the page of a GET.
  it('answers a HEAD request with the status and the headers of the page', async () => {
    const render = async () => ({
      status: 200,
      head: '',
      body: '<p>Hi</p>',
      headers: {},
      state: { url: '/', props: {} },
    })
    const app = await start(createVeneer({ render }))
    try {
      const page = await (await fetch(`${app.url}/`)).arrayBuffer()
      const response = await fetch(`${app.url}/`, { method: 'HEAD' })
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(page.byteLength).toBeGreaterThan(0)
      expect(response.headers.get('content-length')).toBe(String(page.byteLength))
    } finally {
      await app.close()
    }
  })

  it('answers 500 for a 4xx of the sidecar with the default error handler of Express', async () => {
    const veneer = createVeneer({
      render: () => Promise.reject(new RenderRefusedError('the URL is not a path', 400)),
    })
    const app = express()
    app.get('/', async (req, res) => {
      await veneer.render(req, res)
    })
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const { port } = server.address() as AddressInfo
      expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(500)
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
})

// The server functions: the middleware before express.json(), on a real Express server.
functionSuite('Express', async ({ functions, logger, allowedOrigins }) => {
  const veneer = createVeneer({
    render: () => Promise.reject(new Error('no page in this app')),
    functions,
    logger,
    allowedOrigins,
    context: req => ({ user: req.get('x-user') }),
  })
  const app = express()
  app.use(veneer.functions())
  app.use(express.json())
  app.post('/echo', (req, res) => {
    res.json(req.body)
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  return {
    post: (url, headers, body) => httpPost(port, url, headers, body),
    close: () =>
      new Promise<void>(done => {
        server.closeAllConnections()
        server.close(() => done())
      }),
  }
})

describe('veneer.functions() (Express)', () => {
  it('gives each other request to the next handler, with its body', async () => {
    const veneer = createVeneer({ render: () => Promise.reject(new Error('no')), functions: {} })
    const app = express()
    app.use(veneer.functions())
    app.use(express.json())
    app.post('/echo', (req, res) => {
      res.json(req.body)
    })
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const { port } = server.address() as AddressInfo
      const answer = await httpPost(
        port,
        'http://app.test/echo',
        { host: 'app.test', 'content-type': 'application/json' },
        new TextEncoder().encode('{"a":1}'),
      )
      expect(answer.body).toBe('{"a":1}')
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })

  it('gives an error to Express when express.json() read the body first', async () => {
    const veneer = createVeneer({
      render: () => Promise.reject(new Error('no')),
      functions: { nothing: fixtureFunctions.nothing },
    })
    const app = express()
    app.use(express.json())
    app.use(veneer.functions())
    const caught: ErrorRequestHandler = (error: Error, _req, res, _next) => {
      res.status(500).type('text').send(error.message)
    }
    app.use(caught)
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const { port } = server.address() as AddressInfo
      const answer = await httpPost(
        port,
        'http://app.test/_veneer/fn/nothing',
        {
          host: 'app.test',
          origin: 'http://app.test',
          'veneer-function': '1',
          'content-type': 'application/json',
        },
        new TextEncoder().encode('{"args":{}}'),
      )
      expect(answer).toMatchObject({
        status: 500,
        body: 'veneer.functions(): a body parser read the body first: put it before express.json()',
      })
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })

  it('needs the functions option', () => {
    const veneer = createVeneer({ render: () => Promise.reject(new Error('no')) })
    expect(() => veneer.functions()).toThrow('give the functions option to createVeneer')
  })
})

async function fetchPage(url: string, path: string, headers: Record<string, string>) {
  const response = await fetch(`${url}${path}`, { headers, redirect: 'manual' })
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: await response.text(),
  }
}
