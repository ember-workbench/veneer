# @veneer-ts/test-support

Test helpers for [Veneer](https://ember-workbench.dev/veneer/): request builders, and fast component
tests in Node.

> Veneer is not released. Do not use this package in production yet.

## Request builders

```ts
import { renderRequest } from '@veneer-ts/test-support'

const request = renderRequest({ url: '/posts/1', props: { post } })
```

- `renderRequest(parts?)`: a valid render request. The parts that the test gives replace the
  defaults (`url: '/'`, no headers, no props).

The root entry does not import Ember.

The Harnessed harnesses of the Veneer components come here, when Veneer has components.

## Component tests in Node

`@veneer-ts/test-support/ember` renders Ember in Node, with no browser. A test that only checks
the HTML of a component does not need a browser: it runs in Node. The speed test of this package
renders a list of ten class components in approximately 2 ms (the mean of 200 renders). The helpers use the parts of the server render of Veneer: `renderComponent`
from `@ember/renderer`, and a SimpleDOM document.

```ts
// tests/byline.test.ts (Vitest)
import { describe, expect, it } from 'vitest'
import { template } from '@ember/template-compiler/runtime'
import { renderToString } from '@veneer-ts/test-support/ember'
import Byline from '../app/components/byline'
import Card from '../app/components/card'

describe('Byline', () => {
  it('shows the name in capitals', () => {
    expect(renderToString(Byline, { args: { name: 'ada' } })).toBe('<p class="byline">By ADA</p>')
  })
})

describe('Card', () => {
  it('shows its block', () => {
    const Page = template('<Card @title="News">The body</Card>', { scope: () => ({ Card }) })
    expect(renderToString(Page)).toContain('The body')
  })
})
```

The test runner must resolve the bare Ember names (`@ember/*`) to ember-source, as an app build
does. In Vitest, the plugin of the Veneer `vitest.config.ts` does it. In Node, the hooks of
`@veneer-ts/ssr` do it: `node --import @veneer-ts/ssr/register`.

### `renderToString(component, { args?, owner? })`

Renders one component and gives its HTML. It is synchronous.

- `component`: a class component, or a template-only component that `template()` from
  `@ember/template-compiler/runtime` makes. To give a block to a component, render a
  template-only component that calls it with the block, as in the example above.
- `args`: the args of the component (`@name`).
- `owner`: the owner of the component. Services and other lookups come from it, for example an
  `ApplicationInstance`. Without an owner, each render gets a new empty owner. A render with
  your owner is approximately two times faster, because Ember keeps one renderer for each owner.

After it reads the HTML, `renderToString` destroys the render. A change of tracked state after
the call does not render the component again. Without an owner, it also destroys the new owner,
after an error too.

### `renderLive(component, { args?, owner? })`

Renders one component and keeps the render. After a change of tracked state, Ember renders the
component again in a later task: `await renderSettled()` (from `@ember/renderer`) before you
read the HTML again. The options are the options of `renderToString`.

```ts
import { renderSettled } from '@ember/renderer'
import { trackedObject } from '@ember/reactive/collections'
import { template } from '@ember/template-compiler/runtime'
import { renderLive } from '@veneer-ts/test-support/ember'

const state = trackedObject({ count: 1 })
const live = renderLive(template('<p>{{@state.count}}</p>'), { args: { state } })
// live.html() is '<p>1</p>'.
state.count = 2
await renderSettled()
// live.html() is '<p>2</p>'.
live.destroy()
```

- `html()` gives the HTML of the component now.
- `destroy()` destroys the render. Without an owner in the options, it also destroys the new
  owner. Call it at the end of the test.

The render is not interactive, as for `renderToString`.

### `ssrTestApp({ map?, registry? })`

Makes a small Ember app for a route-level test, and gives its server renderer
(`createEmberRenderer` of `@veneer-ts/ssr/ember`):

```ts
import { template } from '@ember/template-compiler/runtime'
import { renderRequest } from '@veneer-ts/test-support'
import { ssrTestApp } from '@veneer-ts/test-support/ember'

const render = ssrTestApp({
  map() {
    this.route('post', { path: '/posts/:id' })
  },
  registry: {
    'route:post': PostRoute,
    'template:post': template('<h1>{{@model.title}}</h1>'),
  },
})

const result = await render(renderRequest({ url: '/posts/1', props: { title: 'Ship it' } }))
// result.status is 200, and result.body is the HTML of the page.
```

The router uses the location `none`. The resolver finds nothing, so register each route,
template, controller and service that the test needs. Ember makes a default route and controller
for a route without one.

### Limits

- No browser API. A component that uses `window`, `document`, `localStorage` or `fetch` while it
  renders fails, as it does in a server render.
- The render is not interactive. Modifiers do not run: `{{on "click"}}` and a modifier that
  uses the DOM API have no effect. Test them in a browser.
- The document is SimpleDOM. It has only the parts of the DOM that Ember uses to render.
- The HTML is the HTML of a server render. Glimmer writes an empty comment (`<!---->`) for a
  block with no content, for example `{{#if}}` when the condition is false.
- For a test that clicks and then reads the DOM, use a browser test (`@ember/test-helpers`).
  For a change of tracked state, `renderLive` is sufficient.

### The global `Element` (a work-around)

`renderComponent` of ember-source 7.4.2 reads the global `Element`
(`dist/dev/packages/shared-chunks/index-CIxO0NXy.js`, line 1590:
`if (!existing && into instanceof Element)`). Node has no `Element`, so the call fails with
`ReferenceError: Element is not defined`. When there is no global `Element`, `renderToString`
defines one for the length of the synchronous call only, and removes it in a `finally` block.
No SimpleDOM element is an instance of it. An `Element` that is there before the call (from
happy-dom or jsdom, for example) does not change. The tests show that `Element` is not defined
after the call, also after an error. Remove the work-around when Ember checks for `Element`
before it uses it.

## License

MIT. See [LICENSE](https://github.com/ember-workbench/veneer/blob/main/LICENSE).
