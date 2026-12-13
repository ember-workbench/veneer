# @veneer-ts/router

A typed router for [Veneer](https://ember-workbench.dev/veneer/). The `veneer-routes` command reads
the router file of an Ember app and writes the route names and their dynamic segments as
TypeScript types. `typedRouter` uses these types to check each call to `transitionTo`,
`replaceWith`, `urlFor` and `isActive`. The app runs on stock Ember: the typed router calls the
router service of Ember.

> Veneer is not released. Do not use this package in production yet.

## Without Veneer, and with Veneer

The router service of Ember takes any string as a route name, and any values as models. Ember
finds an error only when the code runs:

```ts
// Without Veneer: no type errors here. Each call fails when it runs.
this.router.transitionTo('post.coment', post) // "The route post.coment was not found"
this.router.urlFor('archive', 2026) // "Missing params: year"
this.router.transitionTo('about', 1) // "More context objects were passed than there are ..."
```

With Veneer, TypeScript finds the same errors:

```ts
import { typedRouter } from '@veneer-ts/router'
import type { RouteModels } from '../types/veneer-routes'

const routes = typedRouter<RouteModels>(this.router)
routes.transitionTo('post.coment', post) // type error: 'post.coment' is not a route
routes.urlFor('archive', 2026) // type error: archive takes a model object, or two ids
routes.transitionTo('about', 1) // type error: about has no dynamic segment
routes.transitionTo('post.comment', post, comment) // correct
routes.urlFor('archive', 2026, 12) // correct: "/archive/2026/12"
```

## The workflow

1. Write the types from the router file:

   ```sh
   npx veneer-routes generate
   # veneer-routes: wrote types/veneer-routes.d.ts (14 routes)
   ```

   The command reads `app/router.ts`, or `app/router.js` when there is no `app/router.ts`. It
   writes `types/veneer-routes.d.ts`. Change the two files with `--router <file>` and
   `--out <file>`.

2. Commit the output file. Run `generate` again after each change to the router.

3. In CI, make sure that the file agrees with the router:

   ```sh
   npx veneer-routes check
   # veneer-routes: types/veneer-routes.d.ts is up to date
   ```

   `check` does not write a file. It exits with 1 when the file is out of date or does not
   exist, and with 0 when it is up to date.

The exit codes: 0 when the command is successful, 1 for an out-of-date file or a syntax error in
the router file, and 2 for a usage error (an unknown command or option, or no router file).

The command writes a warning for each form that it cannot read, with the file, the line and the
column. A warning does not change the exit code:

```text
app/router.ts:12:3: warning: this.mount() mounts the engine 'blog'. veneer-routes does not read engines: its routes are not in the types.
```

`check` compares the full text of the file. The file has the style of Prettier with
`semi: false`, `singleQuote: true` and `printWidth: 100`. If the app formats `types/` with
other options, add the file to `.prettierignore`.

## The generated file

For this router:

```ts
Router.map(function () {
  this.route('about')
  this.route('post', { path: '/posts/:post_id' }, function () {
    this.route('comment', { path: '/comments/:comment_id' })
  })
  this.route('archive', { path: '/archive/:year/:month' })
})
```

`veneer-routes generate` writes (in part):

```ts
export type RouteName =
  'about' | 'application' | 'archive' | 'index' | 'post' | 'post.comment' | 'post.index'

export interface RouteParams {
  about: {}
  archive: { year: string; month: string }
  post: { post_id: string }
  'post.comment': { comment_id: string }
  // ...
}

export interface RouteModels {
  about: []
  archive: [['year', 'month']]
  post: [['post_id']]
  'post.comment': [['post_id'], ['comment_id']]
  // ...
}
```

- `RouteName`: each route that the app can go to by its name. The loading and error substates
  are not in it.
- `RouteParams`: the `params` that the `model` hook of each route gets. These are the dynamic
  segments of the route itself, not of its parents. Use it in a route:
  `model(params: RouteParams['post'])`. Ember also puts the query params of the route in
  `params`: they are not in this type.
- `RouteModels`: the models that the typed router takes for each route, in order. There is one
  item for each route, from the root to the route, that has dynamic segments. The item has the
  names of the segments that the model fills.

## The typed router

```ts
import Component from '@glimmer/component'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { typedRouter } from '@veneer-ts/router'
import type { RouteModels } from 'my-app/types/veneer-routes'

export default class PostActions extends Component<{ Args: { post: Post } }> {
  @service declare router: RouterService

  get routes() {
    return typedRouter<RouteModels>(this.router)
  }

  openComments = () => {
    this.routes.transitionTo('post.comment', this.args.post, 'latest')
  }
}
```

`typedRouter<RouteModels>(router)` gives an object with these methods. Each method calls the
method of the router service with the same arguments, in the same order: the route name, the
models, then the options.

| Method                                 | Returns      |
| -------------------------------------- | ------------ |
| `transitionTo(name, ...models, opts?)` | `Transition` |
| `replaceWith(name, ...models, opts?)`  | `Transition` |
| `urlFor(name, ...models, opts?)`       | `string`     |
| `isActive(name, ...models?, opts?)`    | `boolean`    |
| `service`                              | the service  |

- A model is an id (a string or a number), or a model object. Ember puts an id in the URL and
  runs the `model` hook of the route. Ember uses a model object as the model, and does not run
  the `model` hook.
- A route with two dynamic segments in its path (`/archive/:year/:month`) takes one model
  object, or one id for each segment: `urlFor('archive', { year, month })` or
  `urlFor('archive', 2026, 12)`. This is how router_js reads the models.
- The options are the last argument: `{ queryParams: { sort: 'new' } }`. Ember reads an object
  with a `queryParams` key as the options. Thus such an object is not a model, and the types do
  not permit it in the place of a model.
- `isActive` also takes no models: then the route is active with any model.
- Give the type argument. `typedRouter(router)` without `<RouteModels>` has no routes, so each
  call is a type error.
- For a URL (`transitionTo('/posts/1')`) or a transition with only query params, use the router
  service: `routes.service`.

Ember can fill a missing model from the current route: `transitionTo('post.comment', comment)`
works when the app shows a post. The typed router does not permit it. Give each model, so that
the call does not depend on the current route.

### `@route` of `<LinkTo>`

The types of `<LinkTo>` take any string as `@route`, and Veneer does not change them. For a link
component of the app, use `RouteName` as the type of the argument:

```ts
import Component from '@glimmer/component'
import type { RouteName } from 'my-app/types/veneer-routes'

interface NavLinkSignature {
  Args: { route: RouteName; label: string }
}

export default class NavLink extends Component<NavLinkSignature> {}
```

With Glint, `<NavLink @route="post.coment" />` is a type error. The models of `<LinkTo>` are not
typed.

## The routes that Ember adds

The parser does the same steps as Ember (the DSL in `@ember/routing/lib/dsl.js`, `map` in
route-recognizer, `Router#map` in router_js), so the names and the URLs are the same. The tests
compare the result with the router of a real Ember app.

- `application`: the root route, with the path `/`.
- `index` and `<parent>.index`: Ember adds an index route with the path `/` to each level that
  has no route with the path `/` or `''`, and no route with the name `index`.
- `loading`, `error`, `<parent>.loading` and `<parent>.error`: the substates of each level. The
  path of an error substate is `/_unused_dummy_error_path_route_<name>/:error`.
- `<name>_loading` and `<name>_error`: Ember adds these when the app has a module-based resolver
  (ember-resolver). `parseRouter` adds them by default (`enableLoadingSubstates: true`).
- A parent route has a name (so the app can go to it) when a child has the path `/` or `''`, or
  a name that ends in `.index`. Then the parent has the URL of that child.
- When two routes of one level have the same path, Ember keeps only the last one. The parser
  writes a warning.

## The API

- `parseRouter(source, { filename?, enableLoadingSubstates? })`: reads a router file. It returns
  `{ tree, routes, warnings }`. `tree` is the application route with its child routes (each
  `RouteNode` has `name`, `path`, `url`, `segments`, `kind`, `implicit`, `routable`, `loc` and
  `children`). `routes` has each route that the app can go to by its name (`RouteEntry`:
  `name`, `url`, `params`, `models`, `kind`, `implicit`, `loc`). A `.js`, `.mjs` or `.cjs` file
  is JavaScript, else TypeScript. A syntax error throws a `RouterSyntaxError` with `line` and
  `column`.
- `generateRouteTypes(map, { source? })`: the text of the declaration file.
- `typedRouter<RouteModels>(router)`: the typed router. The types `TypedRouter`, `RouteArgs`,
  `RouteModelMap`, `RouteId`, `RouteModelObject` and `TransitionOptions` describe it.

Lines and columns start at 1.

## Known gaps

- Engines: `this.mount()` gives a warning. The routes of an engine are not in the types.
- The parser reads only literals. A route name, a path or a `resetNamespace` option that is
  not a literal, a spread, an `if` around routes and a callback that is not a function
  expression each give a warning. The parser skips the route (or does not read its children).
- The types of a model are `string | number | object`. The types do not know the model class
  of each route.
- The query params are `Record<string, unknown>`. They are not typed for each route. See
  `@veneer-ts/query-params` for typed query params.
- `currentRouteName` is not typed. During a transition it can be a substate, such as
  `post_loading`.

## License

MIT. See [LICENSE](https://github.com/ember-workbench/veneer/blob/main/LICENSE).
