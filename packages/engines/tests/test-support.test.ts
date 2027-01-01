// @vitest-environment happy-dom
// `setupEngine` and `loadEngine`, in a test context of `@ember/test-helpers`, as ember-qunit
// makes it. The host has the strict resolver of Ember, or ember-resolver with lazy engines.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isDestroyed } from '@ember/destroyable'
import { getEngineParent } from '@ember/engine'
import type EngineInstance from '@ember/engine/instance'
import Service from '@ember/service'
import { setApplication, setupContext, settled, teardownContext } from '@ember/test-helpers'
import type { TestContext } from '@ember/test-helpers'
import { loadEngine, setupEngine } from '@veneer-ts/engines/test-support'
import Resolver from 'ember-resolver'
import { engineClass, engineRouter, hostClass, type HostOptions } from './support/host'

// `@ember/test-helpers` compiles three templates when it loads, for `setupRenderingContext`. In an
// app, Babel does that at the build. No test in this file renders, so the templates stay empty.
vi.mock('@ember/template-compilation', () => ({ precompileTemplate: () => ({}) }))

class Session extends Service {
  person = 'Ada'
}
class Posts extends Service {
  count = 3
}

const blog = engineClass(
  'blog',
  { services: ['session'], externalRoutes: ['home'] },
  { './services/posts': Posts },
)
const engines = {
  blog: { dependencies: { services: ['session'], externalRoutes: { home: 'index' } } },
}

/** The test context, as `setupTest()` of ember-qunit makes it. */
let context: TestContext

async function start(options: HostOptions, resolver?: ReturnType<typeof Resolver.withModules>) {
  const Host = hostClass(options)
  const app = Host.create({
    autoboot: false,
    ...(resolver && { Resolver: resolver, modulePrefix: 'host', modules: undefined }),
  })
  setApplication(app as Parameters<typeof setApplication>[0])
  context = await setupContext({})
}

const instance = (value: unknown): EngineInstance => value as EngineInstance

afterEach(async () => {
  await teardownContext(context)
  Reflect.deleteProperty(globalThis, '_embroiderEngineBundles_')
})

describe('loadEngine', () => {
  beforeEach(() =>
    start({ engines, modules: { './engines/blog': blog, './services/session': Session } }),
  )

  it('builds and boots the engine, with the services that the host gives', async () => {
    const engine = await loadEngine('blog')
    expect(engine.lookup('service:session')).toBe(context.owner.lookup('service:session'))
    expect(engine.lookup('service:posts')).toBeInstanceOf(Posts)
    expect(getEngineParent(engine)).toBe(context.owner)
  })

  it('mounts the engine at its name, so its router has the routes of the host', async () => {
    const engine = await loadEngine('blog')
    expect(engine.routable).toBe(true)
    expect(engine.mountPoint).toBe('blog')
    // `home` is the route `index` of the host.
    expect(engineRouter(engine).urlForExternal('home')).toBe('/')
  })

  it('gives a new instance for each call', async () => {
    expect(await loadEngine('blog')).not.toBe(await loadEngine('blog'))
  })

  it('destroys the engine with the test context', async () => {
    const engine = await loadEngine('blog')
    await teardownContext(context)
    await settled()
    expect(isDestroyed(engine)).toBe(true)
    context = await setupContext({})
  })

  it('rejects with the error of the boot', async () => {
    await teardownContext(context)
    await start({ modules: { './engines/blog': blog } })
    await expect(loadEngine('blog')).rejects.toThrow(
      "Engine 'blog' needs the service 'session', and its host does not give it.",
    )
  })

  it('rejects with the error of Ember when the host has no such engine', async () => {
    await expect(loadEngine('shop')).rejects.toThrow(
      "You attempted to mount the engine 'shop', but it is not registered with its parent.",
    )
  })
})

describe('loadEngine with no test context', () => {
  it('stops with a clear error', async () => {
    await start({})
    await teardownContext(context)
    await expect(loadEngine('blog')).rejects.toThrow(
      '`loadEngine` needs a test context. Call it after `setupTest`, `setupRenderingTest` or `setupApplicationTest`.',
    )
    context = await setupContext({})
  })
})

describe('loadEngine with a lazy engine', () => {
  const bundle = () => ({
    names: ['blog'],
    load: vi.fn(async () => ({ default: { 'blog/engine': { default: blog } } })),
  })

  beforeEach(async () => {
    await start(
      { engines },
      Resolver.withModules({ 'host/services/session': { default: Session } }),
    )
  })

  it('loads the bundle of the engine first, as @embroider/router does', async () => {
    const lazy = bundle()
    const other = { names: ['shop'], load: vi.fn() }
    Object.assign(globalThis, { _embroiderEngineBundles_: [other, lazy] })
    const engine = await loadEngine('blog')
    expect(engine.lookup('service:posts')).toBeInstanceOf(Posts)
    expect(lazy.load).toHaveBeenCalledOnce()
    expect(other.load).not.toHaveBeenCalled()
  })

  it('loads the bundle one time for two instances', async () => {
    const lazy = bundle()
    Object.assign(globalThis, { _embroiderEngineBundles_: [lazy] })
    await loadEngine('blog')
    await loadEngine('blog')
    expect(lazy.load).toHaveBeenCalledOnce()
  })
})

describe('setupEngine', () => {
  beforeEach(() =>
    start({ engines, modules: { './engines/blog': blog, './services/session': Session } }),
  )

  /** The `hooks` of a QUnit module, and a function that runs its `beforeEach` hooks. */
  function qunitHooks() {
    const before: ((this: object) => void | Promise<void>)[] = []
    return {
      hooks: { beforeEach: (hook: (typeof before)[number]) => void before.push(hook) },
      run: async (self: object) => {
        for (const hook of before) await hook.call(self)
      },
    }
  }

  it('sets `this.engine` before each test', async () => {
    const { hooks, run } = qunitHooks()
    setupEngine(hooks, 'blog')
    await run(context)
    const engine = instance(Reflect.get(context, 'engine'))
    expect(engine.lookup('service:posts')).toBeInstanceOf(Posts)
  })

  it('stops when a test module calls it two times', async () => {
    const { hooks, run } = qunitHooks()
    setupEngine(hooks, 'blog')
    setupEngine(hooks, 'blog')
    await expect(run(context)).rejects.toThrow(
      'You cannot use `setupEngine` twice for the same test setup. If you need to set up multiple engines, use `loadEngine` directly.',
    )
  })
})
