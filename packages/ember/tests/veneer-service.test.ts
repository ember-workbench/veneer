import { afterEach, describe, expect, it } from 'vitest'
import Application from '@ember/application'
import EmberRouter from '@ember/routing/router'
import Route from '@ember/routing/route'
import { getOwner } from '@ember/owner'
import { template } from '@ember/template-compiler/runtime'
import { createDocument } from 'simple-dom'
import { createEmberRenderer } from '@veneer-ts/ssr/ember'
import { stateScript } from '@veneer-ts/ssr'
import { renderRequest } from '@veneer-ts/test-support'
import { VeneerService, readState } from '@veneer-ts/ember'

class Router extends EmberRouter {
  override location = 'none'
  override rootURL = '/'
}
Router.map(function () {
  this.route('post', { path: '/posts/:id' })
  this.route('missing', { path: '/*path' })
})

interface Post {
  id: string
  title: string
}

// An app writes `@service declare veneer: VeneerService`. The tests run with no decorator
// transform, so they look the service up.
const veneerOf = (route: Route) => getOwner(route)!.lookup('service:veneer') as VeneerService

// The route takes the post from the props when the host sent it, and fetches it when not.
class PostRoute extends Route {
  override model(params: { id: string }): Post {
    return veneerOf(this).take<Post>('post') ?? { id: params.id, title: `Fetched ${params.id}` }
  }
}

class MissingRoute extends Route {
  override model() {
    veneerOf(this).setStatus(404)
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
  app.register('route:missing', MissingRoute)
  app.register('template:application', template('{{outlet}}'))
  app.register('template:post', template('<h1>{{@model.title}}</h1>'))
  return app
}

describe('VeneerService on the server', () => {
  it('gives the props of the host to a route', async () => {
    const render = createEmberRenderer({ app: createApp })
    const result = await render(
      renderRequest({ url: '/posts/1', props: { post: { title: 'Hi' } } }),
    )
    expect(result.body).toBe('<h1>Hi</h1>')
  })

  it('lets the route fetch when the host sends no props', async () => {
    const render = createEmberRenderer({ app: createApp })
    const result = await render(renderRequest({ url: '/posts/7' }))
    expect(result.body).toBe('<h1>Fetched 7</h1>')
  })

  it('sets the status of the response', async () => {
    const render = createEmberRenderer({ app: createApp })
    const result = await render(renderRequest({ url: '/nothing/here' }))
    expect(result.status).toBe(404)
  })
})

describe('VeneerService in the browser', () => {
  const realDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  afterEach(() => {
    if (realDocument) Object.defineProperty(globalThis, 'document', realDocument)
    else Reflect.deleteProperty(globalThis, 'document')
  })

  // A page that the sidecar rendered: the state script is in the body.
  function pageWith(html: string) {
    const element = (id: string) =>
      id === 'veneer-state' && html
        ? { textContent: /<script[^>]*>(.*)<\/script>/s.exec(html)![1] }
        : null
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { getElementById: element },
    })
  }

  async function serviceOf(app: Application) {
    await app.boot()
    const instance = app.buildInstance()
    // Ember types the option as a DOM Document. In Node it is a SimpleDOM document, as in the
    // renderer and in FastBoot.
    const document = createDocument()
    await instance.boot({
      isBrowser: false,
      document: document as unknown as Document,
      rootElement: document.body,
      shouldRender: false,
    })
    return instance.lookup('service:veneer') as VeneerService
  }

  it('reads the props from the state script, one time for each key', async () => {
    pageWith(stateScript({ url: '/posts/1', props: { post: { title: 'Hi' } } }))
    const veneer = await serviceOf(createApp())
    expect(veneer.isServer).toBe(false)
    expect(veneer.props).toEqual({ post: { title: 'Hi' } })
    expect(veneer.take('post')).toEqual({ title: 'Hi' })
    // The next visit to the route fetches.
    expect(veneer.take('post')).toBeUndefined()
  })

  it('gives empty props when the page has no state: the app runs without Veneer', async () => {
    pageWith('')
    const veneer = await serviceOf(createApp())
    expect(veneer.props).toEqual({})
    expect(veneer.take('post')).toBeUndefined()
    expect(veneer.headers).toEqual({})
    veneer.setStatus(404) // no effect in the browser
  })
})

describe('readState', () => {
  it('returns undefined for a missing or a bad state script', () => {
    expect(readState({ getElementById: () => null })).toBeUndefined()
    expect(readState({ getElementById: () => ({ textContent: 'not json' }) })).toBeUndefined()
    expect(readState({ getElementById: () => ({ textContent: '[]' }) })).toBeUndefined()
  })

  it('reads the state that stateScript writes, with the escaped characters', () => {
    const state = { url: '/', props: { html: '</script><b>& ' } }
    const textContent = /<script[^>]*>(.*)<\/script>/s.exec(stateScript(state))![1]!
    expect(readState({ getElementById: () => ({ textContent }) })).toEqual(state)
  })

  it('reads the CSRF token of the host, and ignores a token that is not a string', () => {
    const read = (state: object) =>
      readState({ getElementById: () => ({ textContent: JSON.stringify(state) }) })
    expect(read({ url: '/', props: {}, csrf: 'abc' })).toEqual({ url: '/', props: {}, csrf: 'abc' })
    expect(read({ url: '/', props: {}, csrf: 7 })).toEqual({ url: '/', props: {} })
    expect(read({ url: '/', props: {} })).toEqual({ url: '/', props: {} })
  })

  it('reads the CSRF field name, and ignores a name that is not a string', () => {
    const read = (state: object) =>
      readState({ getElementById: () => ({ textContent: JSON.stringify(state) }) })
    expect(read({ url: '/', props: {}, csrfField: '_token' })).toEqual({
      url: '/',
      props: {},
      csrfField: '_token',
    })
    expect(read({ url: '/', props: {}, csrfField: 7 })).toEqual({ url: '/', props: {} })
  })

  it('reads the state of a failed form post, and keeps a bad shape out', () => {
    const read = (state: object) =>
      readState({ getElementById: () => ({ textContent: JSON.stringify(state) }) })
    const base = { url: '/', props: {} }
    const form = { name: 'create-post', error: { kind: 'invalid' }, values: { title: 'Hi' } }
    expect(read({ ...base, form })).toEqual({ ...base, form })
    const noValues = { name: 'create-post', error: { kind: 'failed' } }
    expect(read({ ...base, form: noValues })).toEqual({ ...base, form: noValues })
    expect(read({ ...base, form: 'x' })).toEqual(base)
    expect(read({ ...base, form: { ...form, name: 7 } })).toEqual(base)
    expect(read({ ...base, form: { ...form, error: 'invalid' } })).toEqual(base)
    expect(read({ ...base, form: { ...form, error: { kind: 'other' } } })).toEqual(base)
    expect(read({ ...base, form: { ...form, values: 'x' } })).toEqual(base)
  })

  it('returns undefined when the url or the props have a bad type', () => {
    const read = (state: object) =>
      readState({ getElementById: () => ({ textContent: JSON.stringify(state) }) })
    expect(read({ url: 7, props: {} })).toBeUndefined()
    expect(read({ url: '/', props: [] })).toBeUndefined()
  })
})
