import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createVeneerHost,
  fallbackPageHtml,
  FORM_COOKIE_DELETE,
  FORM_COOKIE_DELETE_SECURE,
  formCookie,
  type FormState,
  islandMarkup,
  pageHtml,
  RendererUnavailableError,
  RenderRefusedError,
  UnsafeRedirectError,
  type IslandRequest,
  type Render,
  type RenderIsland,
  type RenderRequest,
  type RenderResult,
} from '@veneer-ts/ssr'

const result = (parts: Partial<RenderResult> = {}): RenderResult => ({
  status: 200,
  head: '<title>Hi</title>',
  body: '<main>Hi</main>',
  headers: {},
  state: { url: '/posts/1', props: {} },
  ...parts,
})

/** A renderer that keeps each request and answers `answer`. */
function recorder(answer: (request: RenderRequest) => RenderResult | Promise<RenderResult>) {
  const seen: RenderRequest[] = []
  const render: Render = async request => {
    seen.push(request)
    return answer(request)
  }
  return { render, seen }
}

const down: Render = async () => {
  throw new RendererUnavailableError(
    'the sidecar at http://127.0.0.1:1 is not available: ECONNREFUSED',
  )
}

function warnings() {
  const messages: string[] = []
  return { messages, logger: { warn: (message: string) => void messages.push(message) } }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('createVeneerHost: page', () => {
  it('renders the page in the document of pageHtml', async () => {
    const rendered = result({ headers: { 'x-rendered-by': 'veneer' } })
    const options = { assets: { scripts: ['/assets/app.js'] }, lang: 'en' }
    const host = createVeneerHost({ render: async () => rendered, ...options })
    expect(await host.page({ url: '/posts/1', headers: {} })).toEqual({
      redirect: false,
      status: 200,
      headers: {
        'x-rendered-by': 'veneer',
        'content-type': 'text/html; charset=utf-8',
        vary: 'Accept',
      },
      html: pageHtml(rendered, options),
    })
  })

  it('sends the URL, the forwarded headers and the props, and no other header', async () => {
    const { render, seen } = recorder(() => result())
    const host = createVeneerHost({ render })
    await host.page({
      url: '/posts/1?tab=comments',
      headers: { 'accept-language': 'fr-CA', cookie: 'session=secret', authorization: 'Bearer x' },
      props: { post: { title: 'Hi' } },
    })
    expect(seen).toEqual([
      {
        url: '/posts/1?tab=comments',
        headers: { 'accept-language': 'fr-CA' },
        props: { post: { title: 'Hi' } },
      },
    ])
  })

  describe('the veneer-form cookie of a form post that failed', () => {
    const form: FormState = {
      name: 'create-comment',
      error: { kind: 'invalid', fields: { body: ['is required'] } },
      values: { body: '' },
    }
    const cookie = `theme=dark; ${formCookie(form, { secure: false }).split(';')[0]}`

    it('sends the form in the render request, puts it in the state and deletes the cookie', async () => {
      const { render, seen } = recorder(request =>
        result({ state: { url: request.url, props: request.props } }),
      )
      const host = createVeneerHost({ render })
      const answer = await host.page({ url: '/posts/1', headers: { cookie } })
      expect(seen).toEqual([{ url: '/posts/1', headers: {}, props: {}, form }])
      expect(answer.headers['set-cookie']).toBe(FORM_COOKIE_DELETE)
      expect(answer.redirect ? '' : answer.html).toContain(
        '"props":{},"form":{"name":"create-comment",',
      )
    })

    it('puts the form in the props-only answer and deletes the cookie', async () => {
      const host = createVeneerHost({ render: down })
      const answer = await host.page({
        url: '/posts/1',
        headers: { cookie, accept: 'application/vnd.veneer.props+json' },
      })
      expect(answer).toMatchObject({
        status: 200,
        headers: { 'set-cookie': FORM_COOKIE_DELETE },
        html: JSON.stringify({ url: '/posts/1', props: {}, form }),
      })
    })

    it('puts the form in the page for the browser only', async () => {
      const host = createVeneerHost({ render: down, logger: { warn() {} } })
      const answer = await host.page({ url: '/posts/1', headers: { cookie } })
      expect(answer.headers['set-cookie']).toBe(FORM_COOKIE_DELETE)
      expect(answer.redirect ? '' : answer.html).toBe(
        fallbackPageHtml({ url: '/posts/1', props: {}, form }),
      )
    })

    it('deletes a bad cookie, and sends no form', async () => {
      const { render, seen } = recorder(() => result())
      const host = createVeneerHost({ render })
      const answer = await host.page({ url: '/posts/1', headers: { cookie: 'veneer-form=bad!' } })
      expect(seen[0]).not.toHaveProperty('form')
      expect(answer.headers['set-cookie']).toBe(FORM_COOKIE_DELETE)
    })

    it('on HTTPS, reads and deletes only the __Host-veneer-form cookie', async () => {
      const secureCookie = formCookie(form, { secure: true }).split(';')[0]!
      const { render, seen } = recorder(() => result())
      const host = createVeneerHost({ render })
      const answer = await host.page({
        url: '/posts/1',
        secure: true,
        headers: { cookie: `${cookie}; ${secureCookie}` },
      })
      expect(seen[0]?.form).toEqual(form)
      expect(answer.headers['set-cookie']).toBe(FORM_COOKIE_DELETE_SECURE)
    })

    it('on HTTPS, ignores a plain veneer-form cookie and does not delete it', async () => {
      const { render, seen } = recorder(() => result())
      const host = createVeneerHost({ render })
      const answer = await host.page({ url: '/posts/1', secure: true, headers: { cookie } })
      expect(seen[0]).not.toHaveProperty('form')
      expect(answer.headers).not.toHaveProperty('set-cookie')
    })

    it('on HTTP, ignores a __Host-veneer-form cookie and does not delete it', async () => {
      const secureCookie = formCookie(form, { secure: true }).split(';')[0]!
      const { render, seen } = recorder(() => result())
      const host = createVeneerHost({ render })
      const answer = await host.page({ url: '/posts/1', headers: { cookie: secureCookie } })
      expect(seen[0]).not.toHaveProperty('form')
      expect(answer.headers).not.toHaveProperty('set-cookie')
    })

    it('sends no Set-Cookie with no cookie', async () => {
      const host = createVeneerHost({ render: async () => result() })
      const answer = await host.page({ url: '/posts/1', headers: { cookie: 'theme=dark' } })
      expect(answer.headers).not.toHaveProperty('set-cookie')
    })
  })

  it('sends the headers of forwardHeaders', async () => {
    const { render, seen } = recorder(() => result())
    const host = createVeneerHost({ render, forwardHeaders: ['X-Request-Id'] })
    await host.page({
      url: '/',
      headers: new Headers({ 'x-request-id': 'abc', 'accept-language': 'fr' }),
    })
    expect(seen[0]!.headers).toEqual({ 'x-request-id': 'abc' })
  })

  it('sends the JSON form of the props, so the server and the browser read the same props', async () => {
    const { render, seen } = recorder(request =>
      result({ state: { url: request.url, props: request.props } }),
    )
    const host = createVeneerHost({ render })
    const date = new Date('2026-12-06T10:00:00.000Z')
    const answer = await host.page({ url: '/', headers: {}, props: { date, gone: undefined } })
    expect(seen[0]!.props).toEqual({ date: '2026-12-06T10:00:00.000Z' })
    expect(answer.redirect === false && answer.html).toContain(
      '{"date":"2026-12-06T10:00:00.000Z"}',
    )
    await host.page({ url: '/', headers: {} })
    expect(seen[1]!.props).toEqual({})
  })

  it('refuses props that are not an object', async () => {
    const { render, seen } = recorder(() => result())
    const host = createVeneerHost({ render })
    const props = [1] as unknown as Record<string, unknown>
    await expect(host.page({ url: '/', headers: {}, props })).rejects.toThrow(
      new TypeError('veneer: props must be a JSON object'),
    )
    expect(seen).toEqual([])
  })

  it('uses the status of the result, or the status of the host', async () => {
    const host = createVeneerHost({ render: async () => result({ status: 404 }) })
    expect((await host.page({ url: '/', headers: {} })).status).toBe(404)
    expect((await host.page({ url: '/', headers: {}, status: 422 })).status).toBe(422)
  })

  it('gives a redirect for a 302 with a location, with the other headers of the result', async () => {
    const host = createVeneerHost({
      render: async () =>
        result({ status: 302, body: '', headers: { location: '/posts/9', 'x-a': 'b' } }),
    })
    const expected = { redirect: true, status: 302, location: '/posts/9', headers: { 'x-a': 'b' } }
    expect(await host.page({ url: '/p/9', headers: {} })).toEqual(expected)
    // The status of the host applies to a page, not to a redirect.
    expect(await host.page({ url: '/p/9', headers: {}, status: 422 })).toEqual(expected)
  })

  it('gives a page for a status that is not a 3xx, and for a 3xx with no location', async () => {
    const results: Partial<RenderResult>[] = [
      { status: 201, headers: { location: '/a' } },
      { status: 404, headers: { location: '/a' } },
      { status: 302, headers: {} },
    ]
    for (const parts of results) {
      const host = createVeneerHost({ render: async () => result(parts) })
      const answer = await host.page({ url: '/', headers: {} })
      expect(answer).toMatchObject({ redirect: false, status: parts.status })
      expect(answer.headers).not.toHaveProperty('location')
    }
  })

  it('deletes the form cookie in a redirect too', async () => {
    const host = createVeneerHost({
      render: async () => result({ status: 302, headers: { location: '/a' } }),
    })
    const answer = await host.page({ url: '/', headers: { cookie: 'veneer-form=bad' } })
    expect(answer.headers).toEqual({ 'set-cookie': FORM_COOKIE_DELETE })
  })

  it('does not copy the headers of a different body', async () => {
    const body = { 'content-length': '5', 'content-type': 'text/plain', 'x-a': 'b' }
    const page = createVeneerHost({ render: async () => result({ headers: body }) })
    expect((await page.page({ url: '/', headers: {} })).headers).toEqual({
      'x-a': 'b',
      'content-type': 'text/html; charset=utf-8',
      vary: 'Accept',
    })
    const moved = createVeneerHost({
      render: async () => result({ status: 302, headers: { ...body, location: '/a' } }),
    })
    expect((await moved.page({ url: '/', headers: {} })).headers).toEqual({ 'x-a': 'b' })
  })

  it('adds Accept to the vary header of the result, one time', async () => {
    for (const [sent, expected] of [
      ['Accept-Language', 'Accept-Language, Accept'],
      ['Cookie, accept', 'Cookie, accept'],
      ['*', '*'],
    ]) {
      const host = createVeneerHost({ render: async () => result({ headers: { vary: sent! } }) })
      expect((await host.page({ url: '/', headers: {} })).headers['vary']).toBe(expected)
    }
  })

  it('refuses a redirect to a location that is not a path on this site', async () => {
    for (const location of ['https://evil.example/x', '//evil.example/x', '/\\evil.example', '']) {
      const host = createVeneerHost({
        render: async () => result({ status: 302, headers: { location } }),
      })
      const page = host.page({ url: '/', headers: {} })
      await expect(page).rejects.toThrow(UnsafeRedirectError)
      await expect(page).rejects.toThrow(
        `veneer: the renderer sent a redirect to a location that is not a path on this site: ${JSON.stringify(location)}`,
      )
    }
  })

  it('renders the page for the browser and logs a warning when the renderer is not available', async () => {
    const { messages, logger } = warnings()
    const options = { assets: { scripts: ['/assets/app.js'] } }
    const host = createVeneerHost({ render: down, logger, ...options })
    const props = { post: { title: 'Hi' } }
    expect(await host.page({ url: '/posts/1', headers: {}, props })).toEqual({
      redirect: false,
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', vary: 'Accept' },
      html: fallbackPageHtml({ url: '/posts/1', props }, options),
    })
    expect(messages).toEqual([
      'veneer: the renderer is not available (the sidecar at http://127.0.0.1:1 is not available: ECONNREFUSED). ' +
        'The page /posts/1 renders in the browser only.',
    ])
    expect((await host.page({ url: '/', headers: {}, status: 422 })).status).toBe(422)
  })

  it('logs the warning with the logger of the request, when the request has one', async () => {
    const host = createVeneerHost({ render: down, logger: { warn: () => {} } })
    const { messages, logger } = warnings()
    await host.page({ url: '/', headers: {}, logger })
    expect(messages).toHaveLength(1)
  })

  it('writes the warning to console.warn when the options have no logger', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await createVeneerHost({ render: down }).page({ url: '/', headers: {} })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toMatch(/^veneer: the renderer is not available/)
  })

  it('knows the error by its name, so a second copy of @veneer-ts/ssr falls back too', async () => {
    const { messages, logger } = warnings()
    const copy = Object.assign(new Error('down'), { name: 'RendererUnavailableError' })
    const host = createVeneerHost({
      render: async () => {
        throw copy
      },
      logger,
    })
    expect((await host.page({ url: '/', headers: {} })).status).toBe(200)
    expect(messages).toHaveLength(1)
  })

  it('throws the error with fallback: false', async () => {
    const { messages, logger } = warnings()
    const host = createVeneerHost({ render: down, fallback: false, logger })
    await expect(host.page({ url: '/', headers: {} })).rejects.toThrow(RendererUnavailableError)
    expect(messages).toEqual([])
  })

  it('throws each other error: a refused request or an error of the app', async () => {
    const { messages, logger } = warnings()
    for (const error of [new RenderRefusedError('bad url', 400), new Error('the render failed')]) {
      const host = createVeneerHost({
        render: async () => {
          throw error
        },
        logger,
      })
      await expect(host.page({ url: '/', headers: {} })).rejects.toBe(error)
    }
    expect(messages).toEqual([])
  })
})

describe('createVeneerHost: island', () => {
  const props = { post: { title: 'Hi & bye' } }

  function islands() {
    const seen: IslandRequest[] = []
    const renderIsland: RenderIsland = async request => {
      seen.push(request)
      return { status: 200, html: islandMarkup({ ...request, body: '<h2>Hi &amp; bye</h2>' }) }
    }
    return { renderIsland, seen }
  }

  it('gives the markup of the island, and sends the forwarded headers', async () => {
    const { renderIsland, seen } = islands()
    const host = createVeneerHost({ render: down, renderIsland })
    const html = await host.island({
      name: 'PostCard',
      props,
      headers: { 'accept-language': 'en', cookie: 'secret' },
    })
    expect(html).toBe(islandMarkup({ name: 'PostCard', props, body: '<h2>Hi &amp; bye</h2>' }))
    expect(seen).toEqual([{ name: 'PostCard', props, headers: { 'accept-language': 'en' } }])
  })

  it('gives the markup with an empty body and logs a warning when the renderer is not available', async () => {
    const { messages, logger } = warnings()
    const host = createVeneerHost({
      render: down,
      renderIsland: async () => {
        throw new RendererUnavailableError('timeout')
      },
      logger,
    })
    expect(await host.island({ name: 'PostCard', props, headers: {} })).toBe(
      islandMarkup({ name: 'PostCard', props, body: '' }),
    )
    expect(messages).toEqual([
      'veneer: the renderer is not available (timeout). The island PostCard renders in the browser only.',
    ])
  })

  it('throws with fallback: false, and throws each other error', async () => {
    const unavailable = new RendererUnavailableError('timeout')
    const off = createVeneerHost({
      render: down,
      renderIsland: async () => {
        throw unavailable
      },
      fallback: false,
    })
    await expect(off.island({ name: 'PostCard', headers: {} })).rejects.toBe(unavailable)
    const refused = new RenderRefusedError('no island Nope', 404)
    const host = createVeneerHost({
      render: down,
      renderIsland: async () => {
        throw refused
      },
    })
    await expect(host.island({ name: 'Nope', headers: {} })).rejects.toBe(refused)
  })

  it('refuses a bad name or props that are not an object, and sends no request', async () => {
    const { renderIsland, seen } = islands()
    const host = createVeneerHost({ render: down, renderIsland })
    await expect(host.island({ name: 'bad name', headers: {} })).rejects.toThrow(TypeError)
    const list = [1] as unknown as Record<string, unknown>
    await expect(host.island({ name: 'PostCard', props: list, headers: {} })).rejects.toThrow(
      'veneer: props must be a JSON object',
    )
    expect(seen).toEqual([])
  })

  it('gives empty props to the island when the host gives none', async () => {
    const { renderIsland, seen } = islands()
    await createVeneerHost({ render: down, renderIsland }).island({ name: 'Card', headers: {} })
    expect(seen[0]!.props).toEqual({})
  })

  it('throws when the options have no renderIsland', async () => {
    const host = createVeneerHost({ render: down })
    await expect(host.island({ name: 'PostCard', headers: {} })).rejects.toThrow(
      'veneer: the options have no renderIsland, so the host cannot render the island PostCard',
    )
  })
})
