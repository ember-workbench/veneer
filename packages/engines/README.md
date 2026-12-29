# @veneer-ts/engines

Lazy v2 Ember engines in one host app, for [Veneer](https://ember-workbench.dev/veneer/). Each
engine is an Ember app of its own, and the host loads its code only when a person opens it. The
package has the runtime that an engine needs: a base class, links to the host, a router service
and test helpers.

> Veneer is not released. Do not use this package in production yet.

The runtime is a port of the spike in
[ember-engines pull request 924](https://github.com/ember-engines/ember-engines/pull/924). When
ember-engines releases that work, this package is not necessary. Then change your imports to
ember-engines.

## What you need

- `ember-source` `>=7.4.0 <7.7.0`. See [The pin](#the-pin).
- A host app with Vite and `@embroider/compat`, the default for a new Ember app.
- `@embroider/router` 4 and `ember-resolver` 13.3 or later in the host.

## Make an engine

An engine is a v2 addon. Its `package.json` has these parts:

```json
{
  "name": "my-blog",
  "keywords": ["ember-addon", "ember-engine"],
  "exports": {
    "./engine": "./src/engine.js",
    "./engine.js": "./src/engine.js",
    "./routes": "./src/routes.js",
    "./routes.js": "./src/routes.js",
    "./addon-main.cjs": "./addon-main.cjs",
    "./package.json": "./package.json"
  },
  "ember-addon": {
    "version": 2,
    "type": "addon",
    "main": "addon-main.cjs",
    "lazy-engine": true,
    "implicit-modules": ["./routes.js"]
  }
}
```

| Field                          | Why                                                                                 |
| ------------------------------ | ----------------------------------------------------------------------------------- |
| `ember-engine` in `keywords`   | Embroider finds the engine.                                                         |
| `lazy-engine`                  | Embroider puts the engine in a chunk of its own.                                    |
| `routes.js` as implicit module | The host has the routes of the engine from the start, so it can make a URL to them. |

`src/engine.js` has the class of the engine:

```js
import { Engine } from '@veneer-ts/engines'

export default class BlogEngine extends Engine {
  engineName = 'blog'
  modules = import.meta.glob('./{controllers,routes,templates}/**/*.{js,gjs}', { eager: true })
  dependencies = { services: ['session'], externalRoutes: ['home', 'item'] }
}
```

`src/routes.js` has its routes. An engine can mount an engine:

```js
export default function () {
  this.route('post', { path: '/posts/:post_id' })
  this.mount('my-comments', { as: 'comments', path: '/comments' })
}
```

## Mount it in the host

The router extends the router of Embroider. `this.mount` takes the name of the package:

```js
import EmbroiderRouter from '@embroider/router'

export default class Router extends EmbroiderRouter {}

Router.map(function () {
  this.route('account')
  this.route('item', { path: '/items/:item_id' })
  this.mount('my-blog', { as: 'blog', path: '/blog' })
})
```

The `engines` field of the app has what the host gives to each engine, by its `engineName`:

```ts
import type { HostEngines } from '@veneer-ts/engines'

export default class App extends Application {
  engines: HostEngines = {
    blog: {
      dependencies: {
        services: ['session'],
        externalRoutes: { home: 'account', item: 'item' },
      },
    },
  }
}
```

- A service can have a different name in the engine: `services: [{ person: 'session' }]` gives the
  service `session` of the host as `person`. The engine and the host use the same instance.
- When the host does not give a service or a route that the engine needs, the boot of the engine
  stops with an error. The error names what is missing. It also occurs in a production build. Each
  `<LinkTo>` of the host to that engine then throws it too, so the host shows no other page until a
  reload. Open each engine in a test of the host, to find this error before a release.
- An engine with no `dependencies` needs no entry in `engines`.
- An engine in an engine has its own entry. With `this.mount`, the entry is in the `engines` field
  of the app. With `{{mount}}`, it is in the `engines` field of the outer engine. On ember-source
  7.6, an inner engine that the outer engine registers must have its entry in the outer engine, also
  with `this.mount`.

## Go to the host

`dependencies.externalRoutes` of the engine has the names that the engine uses. The host gives the
route for each name. `<LinkToExternal>` makes the link:

```gjs
import { hash } from '@ember/helper';
import { LinkToExternal } from '@veneer-ts/engines';

<template>
  <LinkToExternal @route="home">Your account</LinkToExternal>
  <LinkToExternal @route="item" @model="42" @query={{hash tab="details"}}>Item 42</LinkToExternal>
</template>
```

| Argument            | What it does                                                                                          |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| `@route`            | An external route of the engine.                                                                      |
| `@model`, `@models` | One model or id, or a list of them.                                                                   |
| `@query`            | The query params.                                                                                     |
| `@replace`          | With `true`, a click makes no new entry in the history of the browser.                                |
| `@current-when`     | The external routes, separated by spaces, that make the link active. A boolean sets the active state. |

The link has the class `active` when its route is active. While a model is `null` or `undefined`,
the URL is `#` and a click does nothing. In a template of the host, and in an engine of
`{{mount}}`, `@route` is the name of a route of the host.

The `router` service of an engine uses the names of the routes in the engine. Each method also has
a form for an external route:

```ts
import { service } from '@ember/service'
import type { EngineRouterService } from '@veneer-ts/engines'

export default class Leave extends Component {
  @service declare router: EngineRouterService

  openPost = () => this.router.transitionTo('post', '3')
  leave = () => this.router.transitionToExternal('home')
}
```

| In the engine  | In the host            |
| -------------- | ---------------------- |
| `transitionTo` | `transitionToExternal` |
| `replaceWith`  | `replaceWithExternal`  |
| `urlFor`       | `urlForExternal`       |
| `isActive`     | `isActiveExternal`     |
| `refresh`      | `refreshExternal`      |

It also has `rootURL`, `currentURL`, `currentRouteName`, the route events (`on`, `one`, `off`,
`has`), and `externalRouter`: the `RouterService` of the host. The base class registers the
service. An engine that has a `router` service of its own keeps it.

## Test an engine

`setupEngine` and `loadEngine` start one engine from the app of the test. They need
`@ember/test-helpers` 5.5.1 or later. They load the code of a lazy engine first.

```js
import { setupTest } from 'ember-qunit'
import { setupEngine } from '@veneer-ts/engines/test-support'

module('Unit | blog', function (hooks) {
  setupTest(hooks)
  setupEngine(hooks, 'my-blog')

  test('it has the session of the host', function (assert) {
    assert.strictEqual(this.engine.lookup('service:session').person, 'Ada')
  })
})
```

`loadEngine(name)` gives a promise of an engine instance. Use it when a test needs two engines.
The two functions take the name of the package, as `this.mount` does.

## The pin

`src/version.ts` has `SUPPORTED_EMBER`, `>=7.4.0 <7.7.0`. It is the same range as the peer
dependency on `ember-source`, and a test checks that. The first engine that Ember builds reads
`VERSION` of `@ember/version` (public API). For a version out of the range, it throws an
`UnsupportedEmberError` with the version, the range and the reason. A prerelease (`7.5.0-beta.1`)
is out of the range.

To make the range larger, run the tests on the new ember-source version first. Then change the
peer dependency and `SUPPORTED_EMBER` together.

### The private APIs

The package changes no Ember class. It uses these private APIs. All the paths are in
`node_modules/ember-source/dist/dev/packages/@ember/` of ember-source 7.4.2.

| Private API                                    | Used in                                 | Path                                      |
| ---------------------------------------------- | --------------------------------------- | ----------------------------------------- |
| `Engine#ensureInitializers()`                  | `src/engine.ts`                         | `engine/index.js`                         |
| The `base` option of `EngineInstance.create()` | `src/engine.ts`                         | `engine/instance.js`                      |
| The `mountPoint` of an engine instance         | `src/root-owner.ts`                     | `routing/router.js`, `_getEngineInstance` |
| `EngineInstance#buildChildEngineInstance()`    | `src/test-support.ts`                   | `engine/instance.js`                      |
| `getEngineParent()`                            | `src/engine.ts` and `src/root-owner.ts` | `engine/lib/engine-parent.js`             |

`@ember/engine` exports `getEngineParent()`, but its doc comment says `@private`.
`tests/private-apis.test.ts` has a guard for each API. A guard fails with the name of the API and
the file that uses it, when the API is absent or different.

## Known gaps

- No server rendering. No test renders an engine on a server, and the Veneer renderers do not load
  a lazy engine.
- A host with no `@embroider/compat` is not supported. The spike has a Vite plugin for it, and this
  package does not.
- An engine with no route (`{{mount}}`) loads with its host. No browser test covers it. On
  ember-source 7.4, its `application` template cannot be a component (`.gjs`).
- When the code of an engine does not load, the host stays usable. But some browsers keep the
  failed module, and then a second try fails until a reload. Vite sends the event
  `vite:preloadError` to `window`, so the host can reload the page.
- `<LinkToExternal>` does not have `@disabled`, `@activeClass` and `@preventDefault` of `<LinkTo>`,
  or its `loading` and transition classes.
- The URL of a `<LinkToExternal>` does not show the query params that the route of the host keeps
  from the last visit. A click opens the route with them.
- `loadEngine` mounts the engine at the name of its package. When the host mounts it with `as`, the
  routes of the engine have no URL in the test.
- A loose-mode `.hbs` template cannot use the name `LinkToExternal`. Import the component.
- The browser tests use engines with no build of their own: the Vite build of the host compiles
  their source. No test uses an engine from npm.
- The browser tests use the production build. No test uses the dev server of Vite.

## License

MIT. See [LICENSE](https://github.com/ember-workbench/veneer/blob/main/LICENSE). The runtime comes
from ember-engines, also MIT. `LICENSE-ember-engines` has its copyright notice.
