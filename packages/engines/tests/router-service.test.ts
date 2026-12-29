// The `router` service of an engine: the names of its routes are relative to the engine, and each
// `*External` method takes an external route.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type ApplicationInstance from '@ember/application/instance'
import { destroy } from '@ember/destroyable'
import type EngineInstance from '@ember/engine/instance'
import EmberObject, { computed, get } from '@ember/object'
import { renderSettled } from '@ember/renderer'
import Route from '@ember/routing/route'
import type RouterService from '@ember/routing/router-service'
import type { EngineRouterService, HostEngines } from '@veneer-ts/engines'
import { bootHost, engineClass, engineRouter, hostRouter, mount } from './support/host'

const models: string[] = []
class PostRoute extends Route {
  override model({ id }: { id: string }): { id: string } {
    models.push(id)
    return { id }
  }
}

const Blog = engineClass(
  'blog',
  { externalRoutes: ['home', 'item'] },
  { './routes/post': PostRoute },
)
const engines: HostEngines = {
  blog: { dependencies: { externalRoutes: { home: 'account', item: 'item' } } },
}

let host: ApplicationInstance
let engine: EngineInstance
let external: RouterService
let router: EngineRouterService

beforeEach(async () => {
  models.length = 0
  host = await bootHost({
    engines,
    map() {
      this.route('account')
      this.route('item', { path: '/items/:item_id' })
      this.route('blog-admin')
      this.mount('blog')
    },
    modules: {
      './engines/blog': Blog,
      './route-maps/blog': function (this: { route(name: string, options: object): void }) {
        this.route('post', { path: '/post/:id' })
      },
    },
  })
  engine = mount(host, 'blog')
  await engine.boot()
  external = hostRouter(host)
  router = engineRouter(engine)
})
afterEach(() => {
  destroy(host)
})

/** The calls of one method of the host router, with no transition. */
function calls(method: 'transitionTo' | 'replaceWith' | 'isActive' | 'refresh'): unknown[][] {
  const seen: unknown[][] = []
  vi.spyOn(external, method).mockImplementation(((...args: unknown[]) => {
    seen.push(args)
    return true
  }) as never)
  return seen
}

describe('the names of the routes', () => {
  it('gives the router service of the host', () => {
    expect(router.externalRouter).toBe(external)
  })

  it('makes the URL of a route of the engine', () => {
    expect(router.urlFor('post', 1)).toBe('/blog/post/1')
    expect(router.urlFor('application')).toBe('/blog')
  })

  it('makes the URL of an external route', () => {
    expect(router.urlForExternal('home')).toBe('/account')
    expect(router.urlForExternal('item', 42)).toBe('/items/42')
  })

  it('goes to a route of the engine', () => {
    const to = calls('transitionTo')
    router.transitionTo('post', 1)
    router.transitionTo('application')
    expect(to).toEqual([['blog.post', 1], ['blog']])
  })

  it('replaces the URL with a route of the engine', () => {
    const to = calls('replaceWith')
    router.replaceWith('post', 1)
    expect(to).toEqual([['blog.post', 1]])
  })

  it('gives a URL to the host with no change', () => {
    const to = calls('transitionTo')
    router.transitionTo('/somewhere')
    router.transitionTo('')
    expect(to).toEqual([['/somewhere'], ['']])
  })

  it('gives query params with no route name to the host with no change', () => {
    const to = calls('replaceWith')
    router.replaceWith({ queryParams: { page: 2 } })
    expect(to).toEqual([[{ queryParams: { page: 2 } }]])
  })

  it('goes to an external route', () => {
    const to = calls('transitionTo')
    const replaced = calls('replaceWith')
    router.transitionToExternal('item', 42)
    router.replaceWithExternal('home')
    expect(to).toEqual([['item', 42]])
    expect(replaced).toEqual([['account']])
  })

  it('refuses an external route that the engine does not have', () => {
    expect(() => router.transitionToExternal('help')).toThrow(
      "Engine 'blog' has no external route 'help'.",
    )
  })

  it('asks the host if a route is active', () => {
    const asked = calls('isActive')
    expect(router.isActive('post', 1)).toBe(true)
    expect(router.isActiveExternal('home')).toBe(true)
    expect(router.isActiveExternal('item', 42)).toBe(true)
    expect(asked).toEqual([['blog.post', 1], ['account'], ['item', 42]])
  })

  it('refreshes an external route', () => {
    const refreshed = calls('refresh')
    router.refreshExternal('home')
    expect(refreshed).toEqual([['account']])
  })
})

describe('the current route', () => {
  it('is null before the first transition', () => {
    expect(router.currentRouteName).toBeNull()
    expect(router.currentURL).toBeNull()
    expect(router.rootURL).toBe('/')
  })

  it.each([
    ['/blog', 'index'],
    ['/blog/post/7', 'post'],
  ])('at %s is %s', async (url, name) => {
    await host.visit(url)
    expect(external.currentRouteName).toBe(`blog.${name}`)
    expect(router.currentRouteName).toBe(name)
    expect(router.currentURL).toBe(url)
  })

  it('is null on a route of the host', async () => {
    await host.visit('/account')
    expect(external.currentRouteName).toBe('account')
    expect(router.currentRouteName).toBeNull()
  })

  it('is null on a route of the host that has the same prefix', async () => {
    await host.visit('/blog-admin')
    expect(external.currentRouteName).toBe('blog-admin')
    expect(router.currentRouteName).toBeNull()
  })

  it('is a dependency of a classic computed property', async () => {
    const page = EmberObject.extend({
      router,
      route: computed('router.currentRouteName', () => router.currentRouteName),
    }).create()
    expect(get(page, 'route')).toBeNull()
    await host.visit('/blog/post/7')
    expect(get(page, 'route')).toBe('post')
  })

  it('is "application" when the route of the mount point is current', () => {
    vi.spyOn(external, 'currentRouteName', 'get').mockReturnValue('blog')
    expect(router.currentRouteName).toBe('application')
  })
})

describe('refresh', () => {
  /** The router service of the engine that the router of Ember mounts, not of `engine`. */
  const mounted = (): EngineRouterService => {
    const [found] = seen
    if (!found) throw new Error('the router of Ember did not mount the engine')
    return found
  }
  const seen: EngineRouterService[] = []
  beforeEach(async () => {
    seen.length = 0
    const build = host.buildChildEngineInstance.bind(host)
    vi.spyOn(host, 'buildChildEngineInstance').mockImplementation((name, options) => {
      const instance = build(name, options)
      void instance.boot()
      seen.push(engineRouter(instance))
      return instance
    })
    await host.visit('/blog/post/7')
  })

  it('runs the model hook of an active route again', async () => {
    expect(models).toEqual(['7'])
    await mounted().refresh('post')
    expect(models).toEqual(['7', '7'])
  })

  it('refreshes all the routes of the engine with no name', async () => {
    await mounted().refresh()
    expect(models).toEqual(['7', '7'])
  })

  it('reads an empty name as no name, and does not refresh the host', async () => {
    const refresh = vi.spyOn(external, 'refresh')
    await mounted().refresh('')
    expect(models).toEqual(['7', '7'])
    expect(refresh).not.toHaveBeenCalled()
  })

  it('refuses a route that is not active, and a route that does not exist', async () => {
    // Ember makes the default index route at its first visit.
    await host.visit('/blog')
    await host.visit('/blog/post/7')
    expect(() => mounted().refresh('index')).toThrow('The route "index" is currently not active')
    expect(() => mounted().refresh('nope')).toThrow('The route "nope" was not found')
  })
})

describe('an engine with no mount point', () => {
  it('has no current route, and refuses the name of a route', async () => {
    const routeless = host.buildChildEngineInstance('blog')
    await routeless.boot()
    const own = engineRouter(routeless)
    await host.visit('/blog/post/7')
    expect(own.currentRouteName).toBeNull()
    expect(() => own.urlFor('post', 1)).toThrow(
      'The engine has no mount point, so it has no route "post". Use the *External methods for the routes of the host.',
    )
    expect(own.urlForExternal('home')).toBe('/account')
  })
})

describe('the route events', () => {
  it('reach a function, with the service as `this`, one time for two calls of `on`', async () => {
    const seen: unknown[] = []
    const listener = function (this: unknown): void {
      seen.push(this)
    }
    router.on('routeDidChange', listener)
    router.on('routeDidChange', listener)
    expect(router.has('routeDidChange')).toBe(true)
    await host.visit('/account')
    expect(seen).toEqual([router])
  })

  it('reach a method of a target, by function and by name', async () => {
    const target = {
      count: 0,
      add(): void {
        this.count++
      },
    }
    router.on('routeDidChange', target, 'add')
    router.on('routeWillChange', target, target.add)
    await host.visit('/account')
    expect(target.count).toBe(2)
  })

  it('stop after `off`', async () => {
    const listener = vi.fn()
    const target = { add: vi.fn() }
    router.on('routeDidChange', listener).on('routeDidChange', target, 'add')
    router.off('routeDidChange', listener).off('routeDidChange', target, 'add')
    expect(router.has('routeDidChange')).toBe(false)
    await host.visit('/account')
    expect(listener).not.toHaveBeenCalled()
    expect(target.add).not.toHaveBeenCalled()
  })

  it('reach a second target after `off` for the first target', async () => {
    const [first, second] = [{ add: vi.fn() }, { add: vi.fn() }]
    router.on('routeDidChange', first, 'add').on('routeDidChange', second, 'add')
    router.off('routeDidChange', first, 'add')
    await host.visit('/account')
    expect(first.add).not.toHaveBeenCalled()
    expect(second.add).toHaveBeenCalledTimes(1)
  })

  it('reach a listener of `one` one time', async () => {
    const listener = vi.fn()
    router.one('routeDidChange', listener)
    await host.visit('/account')
    await host.visit('/items/1')
    expect(listener).toHaveBeenCalledTimes(1)
    expect(router.has('routeDidChange')).toBe(false)
  })

  it('refuse a listener that is not a function or a name', () => {
    expect(() => router.on('routeDidChange', undefined as never)).toThrow(
      "A listener for 'routeDidChange' needs a function or the name of a method.",
    )
  })

  it('stop when Ember destroys the engine, and the listeners of the host stay', async () => {
    const inEngine = vi.fn()
    const inHost = vi.fn()
    router.on('routeDidChange', inEngine)
    external.on('routeDidChange', inHost)
    destroy(engine)
    await renderSettled()
    await host.visit('/account')
    expect(inEngine).not.toHaveBeenCalled()
    expect(inHost).toHaveBeenCalledTimes(1)
  })

  it('leave no listener on the host when Ember destroys the engine', async () => {
    const onHost = () => [external.has('routeWillChange'), external.has('routeDidChange')]
    expect(onHost()).toEqual([true, true])
    destroy(engine)
    await renderSettled()
    expect(onHost()).toEqual([false, false])
  })
})
