// The private APIs of Ember that the runtime uses. Each guard passes on the ember-source of the
// repo. Each guard also fails with a clear message on an Ember where the API is absent or
// different: the tests give it a changed one.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type ApplicationInstance from '@ember/application/instance'
import { destroy } from '@ember/destroyable'
import EmberEngine, { getEngineParent, setEngineParent } from '@ember/engine'
import EngineInstance from '@ember/engine/instance'
import { VERSION } from '@ember/version'
import { bootHost, engineClass } from './support/host'
import {
  guardBaseOption,
  guardBuildChildEngineInstance,
  guardEnsureInitializers,
  guardGetEngineParent,
  guardMountPoint,
  type EmberModules,
  type Mounted,
} from './support/private-apis'

const ember: EmberModules = {
  Engine: EmberEngine,
  EngineInstance,
  getEngineParent,
  setEngineParent,
}

let host: ApplicationInstance
beforeEach(async () => {
  host = await bootHost({})
})
afterEach(() => {
  destroy(host)
})

/** The start of each message, and the file that uses the API. */
const message = (api: string, problem: string, file: string): RegExp => {
  const text = [
    `The private API ${api} of ember-source ${VERSION} is not the one that @veneer-ts/engines uses: ${problem}`,
    file,
  ].map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(text.join('.*'))
}

describe('Engine#ensureInitializers()', () => {
  it('is the API that the runtime uses', () => {
    expect(() => guardEnsureInitializers(ember)).not.toThrow()
  })

  it.each([
    ['absent', undefined, 'it is not true that the method is there'],
    [
      'a method that runs nothing',
      () => {},
      'it is not true that the first call runs the initializers',
    ],
    [
      'a method that runs each time',
      function (this: EmberEngine) {
        this.runInitializers()
      },
      'it is not true that the second call does not run them again',
    ],
  ])('stops when it is %s', (_name, value, problem) => {
    class Engine extends EmberEngine {}
    Object.defineProperty(Engine.prototype, 'ensureInitializers', { value })
    expect(() => guardEnsureInitializers({ ...ember, Engine })).toThrow(
      message('Engine#ensureInitializers()', problem, 'packages/engines/src/engine.ts'),
    )
  })
})

describe('the `base` option of EngineInstance.create()', () => {
  it('is the API that the runtime uses', () => {
    expect(() => guardBaseOption(ember)).not.toThrow()
  })

  it('stops when Ember ignores it', () => {
    class Renamed extends EngineInstance {}
    Object.defineProperty(Renamed, 'create', { value: () => EngineInstance.create({}) })
    expect(() => guardBaseOption({ ...ember, EngineInstance: Renamed })).toThrow(
      message(
        'the `base` option of EngineInstance.create()',
        'it throws "',
        'packages/engines/src/engine.ts',
      ),
    )
  })

  it('stops when the instance has a different engine', () => {
    class Other extends EmberEngine {
      override modules = {}
    }
    class Copied extends EngineInstance {}
    Object.defineProperty(Copied, 'create', {
      value: () => EngineInstance.create({ base: Other.create() as EmberEngine }),
    })
    expect(() => guardBaseOption({ ...ember, EngineInstance: Copied })).toThrow(
      /it is not true that the `base` of the instance is the engine/,
    )
  })
})

describe('EngineInstance#mountPoint', () => {
  /** The engine instances that the router of Ember makes for the route map of the guard. */
  async function mountedByEmber(): Promise<Mounted> {
    const app = await bootHost({
      map() {
        this.mount('one')
        this.mount('one', { as: 'two' })
        this.route('deep', function () {
          this.mount('one')
        })
      },
      modules: {
        './engines/one': engineClass('one'),
        './route-maps/one': () => undefined,
      },
    })
    const mounted: { name: string; instance: EngineInstance }[] = []
    const build = app.buildChildEngineInstance.bind(app)
    app.buildChildEngineInstance = (name, options) => {
      const instance = build(name, options)
      mounted.push({ name, instance })
      return instance
    }
    for (const url of ['/one', '/two', '/deep/one']) await app.visit(url)
    destroy(app)
    return mounted
  }

  it('is the API that the runtime uses', async () => {
    const mounted = await mountedByEmber()
    expect(mounted).toHaveLength(3)
    expect(() => guardMountPoint(mounted)).not.toThrow()
  })

  it.each([
    ['absent', [{}, {}, {}]],
    ['a path', [{ mountPoint: '/one' }, { mountPoint: '/two' }, { mountPoint: '/deep/one' }]],
  ])('stops when it is %s', (_name, instances) => {
    expect(() => guardMountPoint(instances.map(instance => ({ name: 'one', instance })))).toThrow(
      message(
        'EngineInstance#mountPoint',
        'it is not true that the instances have the mount points "one", "two" and "deep.one"',
        'packages/engines/src/root-owner.ts',
      ),
    )
  })
})

describe('EngineInstance#buildChildEngineInstance()', () => {
  it('is the API that the runtime uses', () => {
    expect(() => guardBuildChildEngineInstance(ember, host)).not.toThrow()
  })

  it.each([
    ['absent', undefined, 'it is not true that the method is there'],
    [
      'a method that gives a promise',
      async () => ({}),
      'it is not true that it gives an EngineInstance',
    ],
    [
      'a method with no options',
      function (this: EngineInstance, name: string) {
        return EngineInstance.prototype.buildChildEngineInstance.call(this, name)
      },
      'it is not true that the instance has the options',
    ],
  ])('stops when it is %s', (_name, value, problem) => {
    Object.defineProperty(host, 'buildChildEngineInstance', { value })
    expect(() => guardBuildChildEngineInstance(ember, host)).toThrow(
      message(
        'EngineInstance#buildChildEngineInstance()',
        problem,
        'packages/engines/src/test-support.ts',
      ),
    )
  })
})

describe('getEngineParent()', () => {
  it('is the API that the runtime uses', () => {
    expect(() => guardGetEngineParent(ember, host)).not.toThrow()
  })

  it.each([
    ['absent', undefined, 'it is not true that the function is there'],
    ['a function that finds no parent', () => undefined, 'it is not true that it gives the parent'],
  ])('stops when it is %s', (_name, value, problem) => {
    expect(() =>
      guardGetEngineParent({ ...ember, getEngineParent: value as typeof getEngineParent }, host),
    ).toThrow(message('getEngineParent()', problem, 'packages/engines/src/engine.ts'))
  })
})
