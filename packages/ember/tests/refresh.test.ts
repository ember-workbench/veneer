// The refresh of the page props (step 4 of the server functions). When an answer has
// `refresh: true`, the call loads the props of the page again with
// `Accept: application/vnd.veneer.props+json`, and the routes run their model hooks again. The
// app runs in happy-dom with a fake `fetch`.
import { afterEach, describe, expect, it, vi } from 'vitest'
import Application from '@ember/application'
import type ApplicationInstance from '@ember/application/instance'
import Component from '@glimmer/component'
import { getOwner } from '@ember/owner'
import { renderSettled } from '@ember/renderer'
import EmberRouter from '@ember/routing/router'
import Route from '@ember/routing/route'
import { template } from '@ember/template-compiler/runtime'
import { PROPS_MEDIA_TYPE as SSR_PROPS_MEDIA_TYPE, stateScript } from '@veneer-ts/ssr'
import {
  PROPS_MEDIA_TYPE,
  serverAction,
  serverFunction,
  VeneerService,
  type VeneerState,
} from '@veneer-ts/ember'
import { openPage, type Page } from './support/dom'

class Router extends EmberRouter {
  override location = 'none'
  override rootURL = '/'
}
Router.map(function () {
  this.route('post', { path: '/posts/:id' })
})

const veneerOf = (owner: object) => getOwner(owner)!.lookup('service:veneer') as VeneerService

// The route takes the post from the props, and "fetches" when the props have none.
class PostRoute extends Route {
  override model(params: { id: string }) {
    return veneerOf(this).take<{ title: string }>('post') ?? { title: `Fetched ${params.id}` }
  }
}

// A component that reads `veneer.props` directly.
class Count extends Component {
  static {
    template('<p class="count">{{this.veneer.props.count}}</p>', { component: this })
  }
  get veneer() {
    return veneerOf(this)
  }
}

class Resolver {
  static create() {
    return new this()
  }
  resolve() {
    return undefined
  }
}

function createApp() {
  const app = Application.create({ autoboot: false, Resolver })
  app.register('router:main', Router)
  app.register('service:veneer', VeneerService)
  app.register('route:post', PostRoute)
  app.register('template:application', template('{{outlet}}'))
  app.register(
    'template:post',
    template('<h1>{{@model.title}}</h1><Count />', { scope: () => ({ Count }) }),
  )
  return app
}

const createComment = serverFunction<{ body: string }, { id: number }>(
  'create-comment',
  { properties: { body: {} } },
  { properties: { id: {} } },
)

const OLD: VeneerState = {
  url: '/posts/1?tab=x',
  props: { post: { title: 'Old' }, count: 1 },
  csrf: 't1',
}
const NEW: VeneerState = {
  url: '/posts/1?tab=x',
  props: { post: { title: 'New' }, count: 2 },
  csrf: 't2',
}

interface Sent {
  method: string
  url: string
  headers: Record<string, string>
  credentials: RequestCredentials | undefined
  mode: RequestMode | undefined
}

/**
 * A fake `fetch`. A POST gets the answer of a server function that asks for a refresh. A GET
 * gets `props()`: the status and the body of the props-only answer.
 */
function fakeHost(props: () => Promise<Response> | Response) {
  const sent: Sent[] = []
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    sent.push({
      method,
      url: String(url),
      headers: init.headers as Record<string, string>,
      credentials: init.credentials,
      mode: init.mode,
    })
    if (method === 'POST')
      return new Response(JSON.stringify({ ok: true, value: { id: 3 }, refresh: true }))
    return props()
  })
  return sent
}

const json = (state: unknown, status = 200) =>
  new Response(JSON.stringify(state), {
    status,
    headers: { 'content-type': 'application/json' },
  })

let page: Page | undefined
let instance: ApplicationInstance | undefined
afterEach(async () => {
  instance?.destroy()
  await renderSettled()
  instance = undefined
  await page?.close()
  page = undefined
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** An answer of the fake `fetch` with the `redirected` and `url` of a real answer. */
const answered = (response: Response, redirected: boolean, url: string) =>
  Object.defineProperties(response, {
    redirected: { value: redirected },
    url: { value: url },
  })

/**
 * Boots the app at the URL of `OLD` in a happy-dom page with the state script of `OLD`. `at` is
 * the URL of the page in the browser, if it is not the URL of `OLD`.
 */
async function boot(at = OLD.url) {
  page = openPage(stateScript(OLD))
  page.window.history.replaceState(null, '', at)
  const into = page.document.createElement('div')
  into.id = 'root'
  page.document.body.appendChild(into)
  const app = createApp()
  await app.boot()
  instance = app.buildInstance()
  await instance.boot({ isBrowser: true, location: 'none', rootElement: '#root' })
  await instance.visit(OLD.url)
  await renderSettled()
  const veneer = instance.lookup('service:veneer') as VeneerService
  return {
    veneer,
    text: () => [into.querySelector('h1')!.textContent, into.querySelector('.count')!.textContent],
  }
}

describe('VeneerService#refresh', () => {
  it('has the media type of @veneer-ts/ssr', () => {
    expect(PROPS_MEDIA_TYPE).toBe(SSR_PROPS_MEDIA_TYPE)
  })

  it('loads the props of the URL, and the template and the model hook show them', async () => {
    const sent = fakeHost(() => json(NEW))
    const { veneer, text } = await boot()
    expect(text()).toEqual(['Old', '1'])

    await veneer.refresh()
    await renderSettled()

    expect(sent).toEqual([
      {
        method: 'GET',
        url: 'http://localhost/posts/1?tab=x',
        headers: { Accept: PROPS_MEDIA_TYPE },
        credentials: 'same-origin',
        mode: 'same-origin',
      },
    ])
    expect(veneer.props).toEqual(NEW.props)
    expect(text()).toEqual(['New', '2'])
  })

  it('sends the full URL of the page with no hash', async () => {
    const sent = fakeHost(() => json(NEW))
    const { veneer } = await boot(`${OLD.url}#comments`)
    await veneer.refresh()
    expect(sent.map(call => call.url)).toEqual(['http://localhost/posts/1?tab=x'])
  })

  // A relative URL that starts with `//` is a URL of a different host.
  it('stays on the origin of the page for a path that starts with //', async () => {
    const sent = fakeHost(() => json(NEW))
    const { veneer } = await boot('http://localhost//evil.example/posts/1')
    await veneer.refresh()
    expect(sent.map(call => [call.url, call.mode])).toEqual([
      ['http://localhost//evil.example/posts/1', 'same-origin'],
    ])
  })

  // After a redirect the answer is the state of a different page: the browser loads that page.
  it.each([
    ['a redirected answer', true, 'http://localhost/login'],
    ['an answer of a different origin', false, 'http://evil.example/posts/1?tab=x'],
  ])('reloads the page for %s, and keeps the props', async (_name, redirected, url) => {
    const reload = vi.fn()
    fakeHost(() => answered(json(NEW), redirected, url))
    const { veneer } = await boot()
    vi.spyOn(globalThis.location, 'reload').mockImplementation(reload)
    await veneer.refresh()
    expect(reload).toHaveBeenCalledOnce()
    expect(veneer.props).toEqual(OLD.props)
  })

  // A function can delete the record of the page. The host then answers the page with 404 and
  // a valid state: the page shows that state.
  it('uses the state of a 4xx answer, for example a 404 after a delete', async () => {
    fakeHost(() => json(NEW, 404))
    const { veneer, text } = await boot()
    await veneer.refresh()
    await renderSettled()
    expect(veneer.props).toEqual(NEW.props)
    expect(text()).toEqual(['New', '2'])
  })

  /** A host that keeps each answer until the test gives it. */
  function heldHost() {
    const answers: ((response: Response) => void)[] = []
    fakeHost(() => new Promise<Response>(resolve => answers.push(resolve)))
    return answers
  }
  const titled = (title: string) => json({ ...NEW, props: { ...NEW.props, title } })

  it('uses the last refresh that started, also when an earlier answer comes later', async () => {
    const answers = heldHost()
    const { veneer } = await boot()
    const first = veneer.refresh()
    const second = veneer.refresh()
    answers[1]!(titled('second'))
    await second
    answers[0]!(titled('first'))
    await first
    expect(veneer.props['title']).toBe('second')
  })

  it('does nothing when the app is destroyed before the answer comes', async () => {
    const answers = heldHost()
    const { veneer } = await boot()
    const refresh = veneer.refresh()
    instance!.destroy()
    await renderSettled()
    instance = undefined
    answers[0]!(titled('late'))
    await expect(refresh).resolves.toBeUndefined()
    // The state of a destroyed app does not go to the next server function call.
    expect(veneer.props).toEqual(OLD.props)
  })

  it('rejects for a 5xx status or a body that is not a state, and keeps the props', async () => {
    let answer = json({ error: 'no' }, 500)
    fakeHost(() => answer)
    const { veneer, text } = await boot()
    await expect(veneer.refresh()).rejects.toThrow(
      'veneer: the props answer of /posts/1?tab=x has the status 500',
    )
    answer = json({ url: '/posts/1', props: [] })
    await expect(veneer.refresh()).rejects.toThrow(
      'veneer: the props answer of /posts/1?tab=x is not a state',
    )
    await renderSettled()
    expect(veneer.props).toEqual(OLD.props)
    expect(text()).toEqual(['Old', '1'])
  })
})

describe('a server function that asks for a refresh', () => {
  it('refreshes the page before the call resolves, and the next call sends the new CSRF token', async () => {
    const sent = fakeHost(() => json(NEW))
    const { veneer, text } = await boot()

    expect(await createComment({ body: 'Hi' })).toEqual({ id: 3 })
    expect(veneer.props).toEqual(NEW.props)
    await renderSettled()
    expect(text()).toEqual(['New', '2'])
    expect(sent.map(call => call.method)).toEqual(['POST', 'GET'])
    expect(sent[0]!.headers['X-CSRF-Token']).toBe('t1')

    await createComment({ body: 'Again' })
    expect(sent[2]!.headers['X-CSRF-Token']).toBe('t2')
  })

  it('keeps serverAction pending until the refresh ends', async () => {
    let release!: () => void
    const held = new Promise<void>(resolve => (release = resolve))
    fakeHost(async () => {
      await held
      return json(NEW)
    })
    const { veneer } = await boot()
    const post = serverAction(createComment)
    const done = post.run({ body: 'Hi' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(post.isPending).toBe(true)
    release()
    expect(await done).toEqual({ id: 3 })
    expect(post).toMatchObject({ isPending: false, value: { id: 3 }, refresh: true })
    expect(veneer.props).toEqual(NEW.props)
  })

  it('gives the value when the refresh fails, and logs the error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let fail: () => Response = () => json({}, 503)
    fakeHost(() => fail())
    const { veneer } = await boot()

    expect(await createComment({ body: 'Hi' })).toEqual({ id: 3 })
    fail = () => {
      throw new TypeError('Failed to fetch')
    }
    expect(await serverAction(createComment).run({ body: 'Hi' })).toEqual({ id: 3 })

    expect(veneer.props).toEqual(OLD.props)
    expect(error.mock.calls.map(([message]) => message)).toEqual([
      'veneer: the refresh of the page failed.',
      'veneer: the refresh of the page failed.',
    ])
    expect(error.mock.calls.map(([, cause]) => String(cause))).toEqual([
      'Error: veneer: the props answer of /posts/1?tab=x has the status 503',
      'TypeError: Failed to fetch',
    ])
  })

  it('reloads the page when no VeneerService runs in the browser', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    fakeHost(() => json(NEW))
    expect(await createComment({ body: 'Hi' })).toEqual({ id: 3 })
    expect(reload).toHaveBeenCalledTimes(1)

    // A destroyed service no longer refreshes.
    await boot()
    instance!.destroy()
    await renderSettled()
    instance = undefined
    vi.stubGlobal('location', { reload })
    await createComment({ body: 'Hi' })
    expect(reload).toHaveBeenCalledTimes(2)
  })
})
