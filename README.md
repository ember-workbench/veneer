# Veneer

Veneer is a downstream distribution of Ember. It adds server-side rendering on Rails, Django,
Laravel, FastAPI, each Rack, WSGI and ASGI app, and Node (Express, Fastify, Hono, NestJS and
Next.js), islands, rehydration, array and object literals and template strings in templates, typed
query params, a typed router and context. It is part of
[Ember Workbench](https://ember-workbench.dev/).

Veneer does not fork Ember. It follows each Ember release, and it keeps a small set of patches.
Each patch names the upstream RFC or pull request that will make it unnecessary.

- An app opts in with a package alias and changes no code.
- Each Ember addon works on Veneer.
- A codemod moves an app back to stock Ember.

## How it works

Veneer has three layers. Each feature goes in the cheapest layer that can hold it.

1. **Plugins on stock Ember.** No patches. They use the Vite build, the template compiler
   plugin, the managers, `Application.visit()` and `renderComponent`.
2. **Shims on private APIs.** Each shim is pinned to Ember versions, and CI tests it on each
   release, beta and canary.
3. **A patched `ember-source`.** Only for changes in the rendering engine. A release bot applies
   the patches to each Ember tag and runs the Ember tests.

## Packages

Each package is built and tested. None is released yet.

| Package                                                         | Folder                  | What it does                                                                                                           |
| --------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `@veneer-ts/ssr`                                                | `packages/ssr`          | The render contract, the Ember renderers for Node, the render sidecar (`veneer-sidecar`, with a token) and its client. |
| `@veneer-ts/express`                                            | `packages/express`      | Express 4 and 5: `veneer.render(req, res, props)` and `veneer.island(req, name, props)`.                               |
| `@veneer-ts/fastify`                                            | `packages/fastify`      | Fastify 5: a plugin, `reply.veneer(props)` and `reply.veneerIsland(name, props)`.                                      |
| `@veneer-ts/hono`                                               | `packages/hono`         | Hono 4 on Node, Bun, Deno, Workers and Vercel Edge: `veneer.render(c, props)` and `veneer.island(c, name, props)`.     |
| `@veneer-ts/nestjs`                                             | `packages/nestjs`       | NestJS 11 on Express: `VeneerModule.forRoot()` and `VeneerService`.                                                    |
| `@veneer-ts/next`                                               | `packages/next`         | Next.js 15 and later, Node and Edge runtimes: `veneer.page()` for a route handler, and `veneer.island(name, props)`.   |
| `@veneer-ts/ember`                                              | `packages/ember`        | `VeneerService` (the props of the host), `bootIslands`, `<Head>` and `visitWithRehydration`.                           |
| `@veneer-ts/compiler`                                           | `packages/compiler`     | Array and object literals (JS and upstream forms), template strings and `this.#private` in templates.                  |
| `@veneer-ts/query-params`                                       | `packages/query-params` | Typed query params: codecs, defaults that stay out of the URL, a first list of Ember quirks.                           |
| `@veneer-ts/router`                                             | `packages/router`       | The typed router: route types from `Router.map` (`veneer-routes`), and `typedRouter`.                                  |
| `@veneer-ts/shims`                                              | `packages/shims`        | Shims on private Ember APIs, pinned to Ember versions: `withArgs` (an object as named args).                           |
| `@veneer-ts/engines`                                            | `packages/engines`      | Lazy v2 Ember engines in one host app: `Engine`, `<LinkToExternal>`, a router service and test helpers.                |
| `@veneer-ts/codemod`                                            | `packages/codemod`      | `veneer adopt` and `veneer eject` move an app to Veneer and back. `veneer add` copies the source of an item into it.   |
| `@veneer-ts/ember-source`                                       | `ember-source`          | `ember-source` with `createContext()` (RFC 1200, ember.js #21450), and its build bot.                                  |
| `@veneer-ts/test-support`                                       | `packages/test-support` | Request builders, and `renderToString` for fast component tests in Node.                                               |
| `veneer-core` (gem)                                             | `ruby/veneer-core`      | The Ruby core (`require "veneer"`), and `Veneer::Rack` for a plain Rack app, Sinatra, Roda or Hanami.                  |
| `veneer-rails` (gem)                                            | `ruby/veneer-rails`     | `render_veneer(props:)` for a Rails controller, and `veneer_island` for a view.                                        |
| `veneer-core` (PyPI)                                            | `python/veneer-core`    | The Python core (`import veneer`): `veneer.wsgi.render()` and `veneer.asgi.render()`.                                  |
| `veneer-django` (PyPI)                                          | `python/veneer-django`  | `veneer_django.render(request, props)` for a Django view, and `{% veneer_island %}`.                                   |
| `veneer-fastapi` (PyPI)                                         | `python/veneer-fastapi` | `await veneer_fastapi.render(request, props)` for a FastAPI route, and `veneer_fastapi.island()`.                      |
| `joegaudet/veneer-laravel`                                      | `php/veneer-laravel`    | Laravel 11 and 12: `Veneer::render($request, $props)`, and `@veneerIsland` for Blade.                                  |
| [Go host adapter](https://ember-workbench.dev/veneer/guide/go/) | `go`                    | `net/http` pages, islands and server functions.                                                                        |

## With or without Veneer

Each Veneer feature is optional. An app on stock Ember keeps its code. Each example below shows
stock Ember first, then a `veneer` fence with the same code on Veneer. The site shows the two as
one block with a "Veneer | Stock Ember" toggle.

```gjs
<PostList @posts={{@model}} @sort={{hash key="date" dir="desc"}} @tags={{array "ember" "ssr"}} />
<Badge @label={{concat @count " new items"}} />
Hello {{this.target}}
```

```gjs veneer
<PostList @posts={{@model}} @sort={{ { key: "date", dir: "desc" } }} @tags={{["ember", "ssr"]}} />
<Badge @label={{`${@count} new items`}} />
Hello {{this.#target}}
```

`@veneer-ts/compiler` writes the stock form back from the Veneer form. It also reads the forms of
the upstream Handlebars parser: `{{["Tom" "Katie" @person]}}` and `{{hello="Hello" target="world"}}`.

```erb
<%# An empty element, and the browser renders the component. %>
<div id="post-card"></div>
```

```erb veneer
<%# The sidecar renders the component in the Rails page, and bootIslands makes it live. %>
<%= veneer_island "PostCard", post: @post.as_json(only: %i[title tags]) %>
```

```ruby
class PostsController < ApplicationController
  # Rails sends the HTML shell, and the Ember app fetches the post.
  def show = render "ember/shell"
end
```

```ruby veneer
class PostsController < ApplicationController
  include Veneer::Rendering

  # Rails sends the post as props, and the sidecar renders the page.
  def show
    render_veneer(props: { post: Post.find(params[:id]).as_json(only: %i[id title body]) })
  end
end
```

`veneer adopt` (the CLI of `@veneer-ts/codemod`) makes the template and build changes in an app,
and writes a test for each file that it changes. `veneer eject` moves the app back to stock Ember.
`veneer add` copies the source of an item, such as `<Head>`, into the app, as the `add` command of
shadcn/ui does (`npx @veneer-ts/codemod add head`). Then you own the copy.

## Speed

`bench/` renders the same Ember app (ember-source 7.4.2) with FastBoot 6 and with Veneer, and
checks that each variant gives the same HTML. The values are the median of 5 runs on Node 24.11.1
in a shared cloud container. A factor of more than 1× is faster than FastBoot.

| Page                | FastBoot, mean | Veneer in the process | Veneer sidecar  | req/s at 10 concurrent requests: FastBoot, Veneer |
| ------------------- | -------------- | --------------------- | --------------- | ------------------------------------------------- |
| `/about` (static)   | 3.02 ms        | 2.35 ms (1.28×)       | 3.46 ms (0.87×) | 373, 485 (1.30×)                                  |
| `/posts` (100 rows) | 36.8 ms        | 23.5 ms (1.56×)       | 30.2 ms (1.22×) | 27.4, 41.9 (1.53×)                                |
| `/posts/:id`        | 4.88 ms        | 3.48 ms (1.40×)       | 4.83 ms (1.01×) | 219, 279 (1.27×)                                  |

The cold start is 182 to 245 ms in the process and 505 to 669 ms for FastBoot. The live heap is
14 to 15 MB, and 27 to 29 MB for FastBoot. The sidecar adds a hop over HTTP and a second process.
See [bench/README.md](bench/README.md) for the fairness rules and the limits, and
`pnpm bench:install && pnpm bench:build && pnpm bench` to run it.

## Status

Veneer is not released. The packages are built and tested, and no version is on npm, RubyGems,
PyPI or Packagist yet.

Stock Glint, Prettier, ESLint, ember-template-lint and the editor grammars do not read the Veneer
template syntax yet. Each one fails, or gives a wrong result. For example, stock Prettier writes
`this.#x` as `this.[#x]`. A prototype hook for each tool passes its test. See
[spikes/tooling/REPORT.md](spikes/tooling/REPORT.md).

- The one-pager: [docs/one-pagers/2026-12-05-veneer/index.html](docs/one-pagers/2026-12-05-veneer/index.html)
- The knowledge base: [docs/index.html](docs/index.html)

## Contribute

Follow the [Skillsaw setup](CONTRIBUTING.md#skillsaw-setup) in a fresh checkout.

## License

MIT. See [LICENSE](LICENSE).
