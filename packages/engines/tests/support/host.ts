// A host app for the unit tests, in Node: `Router.map`, the modules of the app and the `engines`
// map of the host. Ember resolves the modules with its strict resolver (`modules` of an app or an
// engine: https://api.emberjs.com/ember/release/classes/Engine/properties/modules).
import Application from '@ember/application'
import type ApplicationInstance from '@ember/application/instance'
import type EngineInstance from '@ember/engine/instance'
import type { BootOptions } from '@ember/engine/instance'
import EmberRouter from '@ember/routing/router'
import type RouterService from '@ember/routing/router-service'
import { Engine, type EngineDependencies, type HostEngines } from '@veneer-ts/engines'
import type { EngineRouterService } from '@veneer-ts/engines'
import { Window } from 'happy-dom'

type RouteMap = Parameters<typeof EmberRouter.map>[0]

export interface HostOptions {
  map?: RouteMap
  engines?: HostEngines
  modules?: Record<string, unknown>
}

/** The class of a host app. Each call gives a new class, with a router of its own. */
export function hostClass({ map, engines = {}, modules = {} }: HostOptions): typeof Application {
  class Router extends EmberRouter {
    override location = 'none'
    override rootURL = '/'
  }
  if (map) Router.map(map)
  return class Host extends Application {
    override modules = { './router': Router, ...modules }
    engines = engines
  }
}

/**
 * A booted host app, before its first transition. It renders in the body of `document`. With no
 * document, it renders in an empty document of happy-dom, with no modifiers and no events.
 */
export async function bootHost(
  options: HostOptions,
  document?: Document,
): Promise<ApplicationInstance> {
  const app = hostClass(options).create({ autoboot: false }) as Application
  await app.boot()
  const instance = app.buildInstance()
  const page = document ?? (new Window().document as unknown as Document)
  await instance.boot({
    isBrowser: document !== undefined,
    isInteractive: document !== undefined,
    document: page,
    // Ember types `rootElement` as a SimpleDOM element. Here it is a DOM element.
    rootElement: page.body as unknown as BootOptions['rootElement'],
  })
  return instance
}

/** The class of an engine with a name, its needs and its modules. */
export function engineClass(
  engineName: string,
  dependencies?: EngineDependencies,
  modules: Record<string, unknown> = {},
): typeof Engine {
  return class extends Engine {
    override engineName = engineName
    override dependencies = dependencies
    override modules = modules
  }
}

/** The instance of the engine that the router of Ember mounts at `mountPoint`. */
export function mount(
  host: ApplicationInstance,
  name: string,
  mountPoint: string = name,
): EngineInstance {
  return host.buildChildEngineInstance(name, { routable: true, mountPoint })
}

export const engineRouter = (engine: EngineInstance): EngineRouterService =>
  // Ember types `service:router` as its own `RouterService`.
  engine.lookup('service:router') as unknown as EngineRouterService

export const hostRouter = (host: ApplicationInstance): RouterService =>
  host.lookup('service:router') as RouterService
