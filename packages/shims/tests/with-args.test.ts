import { afterEach, describe, expect, it } from 'vitest'
import Application from '@ember/application'
import type ApplicationInstance from '@ember/application/instance'
import EmberRouter from '@ember/routing/router'
import Route from '@ember/routing/route'
import { invokeHelper } from '@ember/helper'
import { setOwner, type default as Owner } from '@ember/owner'
import { renderSettled } from '@ember/renderer'
import { trackedObject } from '@ember/reactive/collections'
import { template } from '@ember/template-compiler/runtime'
import Component from '@glimmer/component'
import { getValue } from '@glimmer/tracking/primitives/cache'
import { captureRenderTree } from '@ember/debug'
import { createDocument } from 'simple-dom'
import { createEmberRenderer } from '@veneer-ts/ssr/ember'
import { withArgs } from '@veneer-ts/shims'

// The tests render a small app in Node, as packages/ssr/tests/ember.test.ts does. The templates
// are strict mode: `template()` of '@ember/template-compiler/runtime' with an explicit scope.
class Router extends EmberRouter {
  override location = 'none'
  override rootURL = '/'
}

class Resolver {
  static create() {
    return new this()
  }
  resolve() {
    return undefined
  }
}

interface GreetingSignature {
  Args: { name: string; greeting: string; punctuation?: string }
}

// A class component. `created` counts its instances, so a test can see if Glimmer makes a new
// instance or keeps the instance.
let created = 0
class Greeting extends Component<GreetingSignature> {
  static {
    template('<p>{{@greeting}}, {{this.loud}}{{@punctuation}}</p>', { component: this })
  }
  constructor(owner: Owner, args: GreetingSignature['Args']) {
    super(owner, args)
    created += 1
  }
  get loud() {
    return this.args.name.toUpperCase()
  }
}

// A template-only component.
const Badge = template('<b>{{@label}} ({{@count}})</b>')

// A component that gives all of its own args to Greeting.
class Forward extends Component<GreetingSignature> {
  static {
    template('<section>{{#let (withArgs Greeting this.args) as |G|}}<G />{{/let}}</section>', {
      component: this,
      scope: () => ({ withArgs, Greeting }),
    })
  }
}

// A component that renders the component that it gets as an arg.
const Slot = template('<div><@body /></div>')

const scope = { withArgs, Greeting, Badge, Forward, Slot }

function createApp(source: string, model: () => object, extra: object = {}) {
  const app = Application.create({ autoboot: false, Resolver } as object) as Application
  app.register('router:main', Router)
  app.register(
    'route:index',
    class extends Route {
      override model() {
        return model()
      }
    },
  )
  app.register('template:application', template('<main>{{outlet}}</main>'))
  app.register('template:index', template(source, { scope: () => ({ ...scope, ...extra }) }))
  return app
}

async function render(source: string, model: object = {}): Promise<string> {
  const result = await createEmberRenderer({ app: () => createApp(source, () => model) })({
    url: '/',
    headers: {},
    props: {},
  })
  return result.body
}

interface TextNode {
  nodeType: number
  nodeValue: string | null
  firstChild: TextNode | null
  nextSibling: TextNode | null
}
const textOf = (node: TextNode): string => {
  if (node.nodeType === 3) return node.nodeValue ?? ''
  let text = ''
  for (let child = node.firstChild; child; child = child.nextSibling) text += textOf(child)
  return text
}

// A booted app instance that stays, so a test can change tracked state and render again.
let instances: ApplicationInstance[] = []
afterEach(() => {
  for (const instance of instances) instance.destroy()
  instances = []
  created = 0
})

async function boot(source: string, model: object, extra: object = {}): Promise<() => string> {
  const app = createApp(source, () => model, extra)
  await app.boot()
  const instance = app.buildInstance()
  instances.push(instance)
  const document = createDocument()
  await instance.boot({
    isBrowser: false,
    // Ember types the option as a DOM Document. In Node it is a SimpleDOM document.
    document: document as unknown as Document,
    rootElement: document.body,
    shouldRender: true,
  })
  await instance.visit('/')
  return () => textOf(document.body as unknown as TextNode)
}

describe('withArgs', () => {
  it('gives the keys of an object to a class component as named args', async () => {
    const body = await render('{{#let (withArgs Greeting @model) as |G|}}<G />{{/let}}', {
      name: 'ada',
      greeting: 'Hello',
    })
    expect(body).toBe('<main><p>Hello, ADA</p></main>')
  })

  it('gives the keys of an object to a template-only component', async () => {
    const body = await render('{{#let (withArgs Badge @model) as |B|}}<B />{{/let}}', {
      label: 'New',
      count: 3,
    })
    expect(body).toBe('<main><b>New (3)</b></main>')
  })

  it('lets an arg of the invocation win over a key of the object', async () => {
    const body = await render(
      '{{#let (withArgs Greeting @model) as |G|}}<G @greeting="Bonjour" />{{/let}}',
      { name: 'ada', greeting: 'Hello' },
    )
    expect(body).toBe('<main><p>Bonjour, ADA</p></main>')
  })

  it('gives all the args of a component to a different component', async () => {
    const body = await render('<Forward @name="ada" @greeting="Hi" @punctuation="!" />')
    expect(body).toBe('<main><section><p>Hi, ADA!</p></section></main>')
  })

  it('gives a component that a different component can invoke', async () => {
    const body = await render('<Slot @body={{withArgs Badge @model}} />', { label: 'x', count: 1 })
    expect(body).toBe('<main><div><b>x (1)</b></div></main>')
  })

  it('works with the component keyword, and the last curry wins', async () => {
    const options = { name: 'ada', greeting: 'Hello' }
    const inner = await render(
      '{{#let (withArgs (component Greeting greeting="Hey") @model) as |G|}}<G />{{/let}}',
      options,
    )
    expect(inner).toBe('<main><p>Hello, ADA</p></main>')
    const outer = await render(
      '{{#let (component (withArgs Greeting @model) greeting="Hey") as |G|}}<G />{{/let}}',
      options,
    )
    expect(outer).toBe('<main><p>Hey, ADA</p></main>')
  })

  it('gives no args for a null object', async () => {
    const body = await render('{{#let (withArgs Badge null) as |B|}}<B />{{/let}}')
    expect(body).toBe('<main><b> ()</b></main>')
  })

  it('gives null for a null component, as the component keyword does', async () => {
    const body = await render(
      '{{#let (withArgs null @model) as |G|}}{{#if G}}<G />{{else}}none{{/if}}{{/let}}',
      { name: 'ada' },
    )
    expect(body).toBe('<main>none</main>')
  })
})

// An error in a template render does not reject `visit()` in ember-source 7.4.2: it is an
// unhandled rejection. So these tests call the helper with `invokeHelper`, public API:
// https://api.emberjs.com/ember/release/functions/@ember%2Fhelper/invokeHelper
describe('withArgs with invokeHelper', () => {
  async function context(): Promise<object> {
    const app = Application.create({ autoboot: false, Resolver } as object) as Application
    app.register('router:main', Router)
    await app.boot()
    const instance = app.buildInstance()
    instances.push(instance)
    const object = {}
    setOwner(object, instance)
    return object
  }

  it.each([
    ['a string as the component', ['greeting', {}], {}, 'not a string'],
    ['a number as the component', [5, {}], {}, 'not number'],
    ['a number as the object', [Greeting, 5], {}, 'must be an object'],
    ['one argument', [Greeting], {}, 'two positional arguments'],
    ['a named argument', [Greeting, {}], { name: 'x' }, 'no named arguments'],
  ])('stops for %s', async (_name, positional, named, message) => {
    const cache = invokeHelper(await context(), withArgs, () => ({ positional, named }))
    expect(() => getValue(cache)).toThrow(message)
  })

  it('gives null for an undefined component, and keeps no component from before', async () => {
    const state = trackedObject<{ component: object | undefined }>({ component: undefined })
    const args = { label: 'a' }
    const cache = invokeHelper(await context(), withArgs, () => ({
      positional: [state.component, args],
    }))
    expect(getValue(cache)).toBeNull()
    state.component = Badge
    const first = getValue(cache)
    expect(first).toBeTypeOf('object')
    state.component = undefined
    expect(getValue(cache)).toBeNull()
    state.component = Badge
    expect(getValue(cache)).not.toBe(first)
  })

  it('makes a new curried component for a different component with the same keys', async () => {
    const state = trackedObject<{ component: object }>({ component: Badge })
    const args = { label: 'a' }
    const cache = invokeHelper(await context(), withArgs, () => ({
      positional: [state.component, args],
    }))
    const first = getValue(cache)
    state.component = Greeting
    expect(getValue(cache)).not.toBe(first)
  })

  it('takes an undefined object as no args', async () => {
    const cache = invokeHelper(await context(), withArgs, () => ({
      positional: [Badge, undefined],
    }))
    expect(getValue(cache)).toBeTypeOf('object')
    expect(getValue(cache)).not.toBeNull()
  })

  it('keeps the curried component while the component and the keys stay the same', async () => {
    const state = trackedObject<{ args: object }>({ args: { label: 'a' } })
    const cache = invokeHelper(await context(), withArgs, () => ({
      positional: [Badge, state.args],
    }))
    const first = getValue(cache)
    expect(first).toBeTypeOf('object')
    state.args = { label: 'b' }
    expect(getValue(cache)).toBe(first)
    state.args = { label: 'b', count: 2 }
    expect(getValue(cache)).not.toBe(first)
  })
})

describe('withArgs and tracked state', () => {
  it('renders the child again when a value in the object changes, with the same instance', async () => {
    const state = trackedObject({ name: 'ada', greeting: 'Hello' })
    const text = await boot('{{#let (withArgs Greeting @model) as |G|}}<G />{{/let}}', state)
    expect(text()).toBe('Hello, ADA')
    state.name = 'grace'
    await renderSettled()
    expect(text()).toBe('Hello, GRACE')
    expect(created).toBe(1)
  })

  it('gives a new key to the child', async () => {
    const state = trackedObject<Record<string, string>>({ name: 'ada', greeting: 'Hello' })
    const text = await boot('{{#let (withArgs Greeting @model) as |G|}}<G />{{/let}}', state)
    expect(text()).toBe('Hello, ADA')
    state['punctuation'] = '!'
    await renderSettled()
    expect(text()).toBe('Hello, ADA!')
  })

  it('keeps the instance when the object is new but has the same keys', async () => {
    const state = trackedObject({ name: 'ada' })
    const text = await boot(
      '{{#let (withArgs Greeting (hash name=@model.name greeting="Hi")) as |G|}}<G />{{/let}}',
      state,
    )
    expect(text()).toBe('Hi, ADA')
    state.name = 'grace'
    await renderSettled()
    expect(text()).toBe('Hi, GRACE')
    expect(created).toBe(1)
  })

  it('renders a template-only child again', async () => {
    const state = trackedObject({ label: 'New', count: 1 })
    const text = await boot('{{#let (withArgs Badge @model) as |B|}}<B />{{/let}}', state)
    state.count = 2
    await renderSettled()
    expect(text()).toBe('New (2)')
  })

  it('renders the child again when an arg of the parent changes', async () => {
    const state = trackedObject({ name: 'ada' })
    const text = await boot('<Forward @name={{@model.name}} @greeting="Hi" />', state)
    expect(text()).toBe('Hi, ADA')
    state.name = 'grace'
    await renderSettled()
    expect(text()).toBe('Hi, GRACE')
    expect(created).toBe(1)
  })

  it('keeps the arg of the invocation when the object changes', async () => {
    const state = trackedObject({ name: 'ada', greeting: 'Hello' })
    const text = await boot(
      '{{#let (withArgs Greeting @model) as |G|}}<G @greeting="Bonjour" />{{/let}}',
      state,
    )
    state.greeting = 'Hola'
    state.name = 'grace'
    await renderSettled()
    expect(text()).toBe('Bonjour, GRACE')
  })

  it('renders a different component when the component changes', async () => {
    const state = trackedObject<{ component: object; args: object }>({
      component: Badge,
      args: { label: 'x', count: 1 },
    })
    const text = await boot(
      '{{#let (withArgs @model.component @model.args) as |C|}}<C />{{/let}}',
      state,
    )
    expect(text()).toBe('x (1)')
    state.component = Greeting
    state.args = { name: 'ada', greeting: 'Hello' }
    await renderSettled()
    expect(text()).toBe('Hello, ADA')
  })
})

// The debug render tree, as Ember Inspector reads it:
//
// - Ember Inspector calls `captureRenderTree(owner)` of '@ember/debug' and shows `node.name`
//   (ember-inspector f02d5209, packages/ember-debug/lib/ember.js, line 189, and
//   packages/ember-debug/lib/render-tree.js, lines 346 and 585-696).
// - In ember-source 7.4.2, `captureRenderTree` reads each renderer that has a live root
//   (dist/dev/packages/shared-chunks/capture-render-tree-BVuL_Ttu.js), and each node comes from
//   `DebugRenderTreeImpl.capture()` (dist/dev/packages/shared-chunks/arguments-LEaMCStR.js,
//   lines 197-326). The dev build always records the tree: `_DEBUG_RENDER_TREE` is `true`
//   (dist/dev/packages/shared-chunks/env-g-kaAFLN.js, line 84).
// - The name of a component is `definition.resolvedName ?? definition.debugName ??
//   manager.getDebugName(definition.state)` (`getDebugName`, arguments-LEaMCStR.js, line 327).
interface TreeNode {
  name: string
  children: TreeNode[]
}
const node = (name: string, ...children: TreeNode[]): TreeNode => ({ name, children })
type Captured = ReturnType<typeof captureRenderTree>[number]
const components = (nodes: readonly Captured[]): TreeNode[] =>
  nodes.flatMap(captured =>
    captured.type === 'component'
      ? [node(captured.name, ...components(captured.children))]
      : components(captured.children),
  )

/** The components of the index template, by name, as Ember Inspector shows them. */
async function inspect(source: string, extra: object = {}): Promise<TreeNode[]> {
  await boot(source, { name: 'ada', greeting: 'Hello', label: 'x', count: 1 }, extra)
  // One app: the components of the route templates of `application` and `index`, then the
  // components of the test.
  const [application, ...others] = components(captureRenderTree(instances.at(-1)!))
  expect(others).toEqual([])
  expect(application!.children).toHaveLength(1)
  return application!.children[0]!.children
}

// The name of a template-only component that has no local name: the default `name` of
// `TemplateOnlyComponentDefinition` in
// node_modules/ember-source/dist/dev/packages/shared-chunks/template-only-DHdQevpG.js.
const UNNAMED = '(unknown template-only component)'

// A class component that gives all of its args to `Badge` through `<Slot @body={{...}} />`.
const panel = (body: string) =>
  class Panel extends Component {
    static {
      template(`<Slot @body={{${body}}} />`, { component: this, scope: () => scope })
    }
  }

// A template that renders `Badge` directly, after the curried component renders.
const Later = template('<i><Badge @label="later" @count={{2}} /></i>', { scope: () => ({ Badge }) })

describe('withArgs in the debug render tree (Ember Inspector)', () => {
  // Each case renders the child with withArgs, and with the component keyword of stock Ember.
  // The names are the same. Each render is a test of its own: Ember removes a destroyed app from
  // the tree only after a microtask.
  describe.each([
    {
      case: 'a class component in a let block',
      withArgs: { source: '{{#let (withArgs Greeting @model) as |G|}}<G />{{/let}}' },
      component: {
        source:
          '{{#let (component Greeting name=@model.name greeting=@model.greeting) as |G|}}<G />{{/let}}',
      },
      names: [node('Greeting')],
    },
    {
      case: 'a template-only component in a let block',
      withArgs: { source: '{{#let (withArgs Badge @model) as |B|}}<B />{{/let}}' },
      component: {
        source:
          '{{#let (component Badge label=@model.label count=@model.count) as |B|}}<B />{{/let}}',
      },
      names: [node(UNNAMED)],
    },
    {
      case: 'a component as the arg of a different component',
      withArgs: { source: '<Slot @body={{withArgs Badge @model}} />' },
      component: {
        source: '<Slot @body={{component Badge label=@model.label count=@model.count}} />',
      },
      names: [node('Slot', node(UNNAMED))],
    },
    {
      case: 'all the args of the parent (this.args) to a component as an arg',
      withArgs: {
        source: '<Panel @label="x" @count={{1}} />',
        scope: { Panel: panel('withArgs Badge this.args') },
      },
      component: {
        source: '<Panel @label="x" @count={{1}} />',
        scope: { Panel: panel('component Badge label=@label count=@count') },
      },
      names: [node('Panel', node('Slot', node(UNNAMED)))],
    },
    {
      case: 'a component that the same template also invokes directly',
      withArgs: {
        source:
          '<Badge @label="a" @count={{1}} />{{#let (withArgs Badge @model) as |B|}}<B />{{/let}}',
      },
      component: {
        source:
          '<Badge @label="a" @count={{1}} />' +
          '{{#let (component Badge label=@model.label count=@model.count) as |B|}}<B />{{/let}}',
      },
      names: [node('Badge'), node('Badge')],
    },
    {
      case: 'a direct invocation in a different template, after the curried component',
      withArgs: {
        source: '{{#let (withArgs Badge @model) as |B|}}<B />{{/let}}<Later />',
        scope: { Later },
      },
      component: {
        source:
          '{{#let (component Badge label=@model.label count=@model.count) as |B|}}<B />{{/let}}' +
          '<Later />',
        scope: { Later },
      },
      names: [node(UNNAMED), node('Later', node(UNNAMED))],
    },
  ])('$case', ({ withArgs, component, names }) => {
    it('withArgs', async () => {
      expect(await inspect(withArgs.source, withArgs.scope)).toEqual(names)
    })

    it('the component keyword of stock Ember', async () => {
      expect(await inspect(component.source, component.scope)).toEqual(names)
    })
  })

  // A direct invocation gives a template-only component its local name. A curried component
  // (withArgs or the component keyword) cannot have it in ember-source 7.4.2. See the README.
  it.each([
    ['<Badge @label="x" @count={{1}} />', [node('Badge')]],
    ['<Greeting @name="ada" @greeting="Hi" />', [node('Greeting')]],
  ])('a direct invocation, %s, has the local name', async (source, names) => {
    expect(await inspect(source)).toEqual(names)
  })
})
