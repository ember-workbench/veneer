// The contract between an engine and its host: what the engine asks for (`dependencies`), what the
// host gives (`engines`), and what stops the boot.
import { afterEach, describe, expect, it } from 'vitest'
import type ApplicationInstance from '@ember/application/instance'
import EngineInstance from '@ember/engine/instance'
import Service from '@ember/service'
import { EngineRouterService, type HostEngines } from '@veneer-ts/engines'
import { bootHost, engineClass, engineRouter, hostRouter, type HostOptions } from './support/host'

class Session extends Service {
  user = 'ada'
}

let host: ApplicationInstance | undefined
afterEach(() => {
  host?.destroy()
  host = undefined
})

/** A host with a `session` service, and one engine that it does not mount. */
async function build(
  name: string,
  dependencies?: Parameters<typeof engineClass>[1],
  engines?: HostOptions['engines'],
  modules?: Record<string, unknown>,
): Promise<EngineInstance> {
  host = await bootHost({
    engines,
    modules: {
      './services/session': Session,
      [`./engines/${name}`]: engineClass(name, dependencies, modules),
    },
  })
  return host.buildChildEngineInstance(name)
}

/** The error of a boot that must fail. */
function failure(engine: EngineInstance): unknown {
  try {
    void engine.boot()
  } catch (error) {
    return error
  }
  throw new Error('the engine did boot')
}

describe('Engine', () => {
  it('builds an instance of an EngineInstance, and boots it with a router service', async () => {
    const engine = await build('blog')
    expect(engine).toBeInstanceOf(EngineInstance)
    await engine.boot()
    expect(engine.lookup('service:router')).toBeInstanceOf(EngineRouterService)
  })

  it('gives the engine the service instance of the host', async () => {
    const engine = await build(
      'blog',
      { services: ['session'] },
      { blog: { dependencies: { services: ['session'] } } },
    )
    await engine.boot()
    expect(engine.lookup('service:session')).toBeInstanceOf(Session)
    expect(engine.lookup('service:session')).toBe(host?.lookup('service:session'))
  })

  it('takes a host service with a different name', async () => {
    const engine = await build(
      'blog',
      { services: ['current-user'] },
      { blog: { dependencies: { services: [{ 'current-user': 'session' }] } } },
    )
    await engine.boot()
    expect(engine.lookup('service:current-user')).toBeInstanceOf(Session)
    expect(engine.lookup('service:current-user')).toBe(host?.lookup('service:session'))
  })

  it('keeps the services of the host that the engine does not ask for out of the engine', async () => {
    const engine = await build('blog', {}, { blog: { dependencies: { services: ['session'] } } })
    await engine.boot()
    expect(engine.lookup('service:router')).toBeInstanceOf(EngineRouterService)
    expect(engine.lookup('service:session')).toBeUndefined()
  })

  it('stops the boot when the host does not give a service, and registers nothing', async () => {
    const engine = await build(
      'blog',
      { services: ['session', 'cart'] },
      { blog: { dependencies: { services: ['session'] } } },
    )
    expect(() => engine.boot()).toThrow(
      "Engine 'blog' needs the service 'cart', and its host does not give it. Add it to `engines.blog.dependencies.services` of the host.",
    )
    expect(engine.hasRegistration('service:session')).toBe(false)
    expect(engine.hasRegistration('service:router')).toBe(false)
  })

  it('stops the boot when the host gives a service that it does not have', async () => {
    const engine = await build(
      'blog',
      { services: ['session'] },
      { blog: { dependencies: { services: [{ session: 'no-such-service' }] } } },
    )
    expect(() => engine.boot()).toThrow(
      "Engine 'blog' needs the service 'session', and its host has no service 'no-such-service'.",
    )
  })

  it('stops the boot when the host does not map an external route', async () => {
    const engine = await build(
      'blog',
      { externalRoutes: ['home'] },
      { blog: { dependencies: { externalRoutes: { help: 'help' } } } },
    )
    expect(() => engine.boot()).toThrow(
      "Engine 'blog' needs the external route 'home', and its host does not map it. Add it to `engines.blog.dependencies.externalRoutes` of the host.",
    )
  })

  it('names the external route when the host gives only services', async () => {
    const engine = await build(
      'blog',
      { externalRoutes: ['home'] },
      { blog: { dependencies: { services: ['session'] } } },
    )
    expect(() => engine.boot()).toThrow(
      "Engine 'blog' needs the external route 'home', and its host does not map it.",
    )
  })

  it('boots an engine that needs nothing in a host with no `engines`', async () => {
    host = await bootHost({
      engines: undefined,
      modules: { './engines/blog': engineClass('blog') },
    })
    expect(Reflect.get(host.base, 'engines')).toBeUndefined()
    const engine = host.buildChildEngineInstance('blog')
    await engine.boot()
    expect(engine.lookup('service:router')).toBeInstanceOf(EngineRouterService)
  })

  it('stops the boot of an engine with no host', () => {
    const Blog = engineClass('blog')
    const engine = Blog.create().buildInstance()
    expect(() => engine.boot()).toThrow("Engine 'blog' has no host.")
  })

  it('stops the boot when the host has no entry for an engine that needs something', async () => {
    const engine = await build('blog', { services: ['session'] })
    expect(() => engine.boot()).toThrow("Engine 'blog' needs the service 'session'")
  })

  it('stops the boot of an engine with no name', async () => {
    host = await bootHost({ modules: { './engines/no-name': engineClass('') } })
    const engine = host.buildChildEngineInstance('no-name')
    expect(() => engine.boot()).toThrow(
      'An engine that extends Engine of @veneer-ts/engines must set `engineName`.',
    )
  })

  it('gives the same error again for a boot that failed', async () => {
    const engine = await build('blog', { externalRoutes: ['home'] })
    const first = failure(engine)
    expect(first).toBeInstanceOf(Error)
    expect(failure(engine)).toBe(first)
    expect(engine.hasRegistration('service:router')).toBe(false)
  })

  it('gives the same promise for a second boot', async () => {
    const engine = await build('blog')
    expect(engine.boot()).toBe(engine.boot())
    expect(engine.hasRegistration('service:router')).toBe(true)
  })

  it('wires the engine one time for two boots', async () => {
    const engine = await build(
      'blog',
      { services: ['session'] },
      { blog: { dependencies: { services: ['session'] } } },
    )
    await engine.boot()
    // Ember refuses to register a service again after its first lookup.
    expect(engine.lookup('service:session')).toBeInstanceOf(Session)
    expect(() => engine.boot()).not.toThrow()
  })

  it('takes its needs from the engine that builds it, and has the router of the app', async () => {
    const needs = { services: ['session'] }
    const Inner = engineClass('inner', needs)
    class Outer extends engineClass('outer', needs, { './engines/inner': Inner }) {
      engines: HostEngines = { inner: { dependencies: needs } }
    }
    host = await bootHost({
      engines: { outer: { dependencies: needs } },
      modules: { './services/session': Session, './engines/outer': Outer },
    })
    const outer = host.buildChildEngineInstance('outer')
    await outer.boot()
    const inner = outer.buildChildEngineInstance('inner')
    await inner.boot()
    expect(inner.lookup('service:session')).toBe(host.lookup('service:session'))
    expect(engineRouter(inner).externalRouter).toBe(hostRouter(host))
  })

  it('keeps a router service that the engine has', async () => {
    class OwnRouter extends Service {}
    const engine = await build('blog', undefined, undefined, { './services/router': OwnRouter })
    await engine.boot()
    expect(engine.lookup('service:router')).toBeInstanceOf(OwnRouter)
  })

  it('gives the router service of the host to an engine that asks for it', async () => {
    const engine = await build(
      'blog',
      { services: ['router'] },
      { blog: { dependencies: { services: ['router'] } } },
    )
    await engine.boot()
    expect(engine.lookup('service:router')).toBe(host?.lookup('service:router'))
    expect(engine.lookup('service:router')).not.toBeInstanceOf(EngineRouterService)
  })

  it('runs the initializers of the engine one time, before the first instance', async () => {
    const calls: string[] = []
    const Blog = engineClass('blog')
    Blog.initializer({ name: 'first', initialize: () => void calls.push('initializer') })
    Blog.instanceInitializer({ name: 'each', initialize: () => void calls.push('instance') })
    host = await bootHost({ modules: { './engines/blog': Blog } })
    await host.buildChildEngineInstance('blog').boot()
    await host.buildChildEngineInstance('blog').boot()
    expect(calls).toEqual(['initializer', 'instance', 'instance'])
  })
})
