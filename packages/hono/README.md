# @veneer-ts/hono

[Veneer](https://ember-workbench.dev/veneer/) for Hono. A Hono handler loads the data of a page and
gives it to the Ember app as props. The Ember app renders the page on the server, and the
handler returns the HTML document. The app in the browser starts from the same props, and does
not fetch the data again.

The adapter uses the Web `Request` and `Response` of Hono only. It imports
`@veneer-ts/ssr/fetch`, which imports no Node API. The tests run it on Node, Bun, Deno,
Cloudflare Workers (workerd) and the Vercel Edge runtime: see [Runtimes](#runtimes).

> Veneer is not released. Do not use this package in production yet.

```bash
pnpm add @veneer-ts/hono @veneer-ts/ssr
```

## Without Veneer and with Veneer

Without Veneer, the server sends an empty page. The browser loads the Ember app, and the app
fetches the post from an API route. The user sees no content until the second request ends.

```js
app.get('/posts/:id', c => c.html(indexHtml))
app.get('/api/posts/:id', async c => c.json(await loadPost(c.req.param('id'))))
```

With Veneer, the handler loads the post one time. The page comes with the HTML of the post, and
the props are in the page for the app in the browser.

```js
import { Hono } from 'hono'
import { createSidecarClient } from '@veneer-ts/ssr/fetch'
import { createVeneer } from '@veneer-ts/hono'

const { render, renderIsland } = createSidecarClient({
  url: process.env.VENEER_URL,
  token: process.env.VENEER_TOKEN,
})
const veneer = createVeneer({ render, renderIsland, assets: { scripts: ['/assets/app.js'] } })

const app = new Hono()
app.get('/posts/:id', async c => veneer.render(c, { post: await loadPost(c.req.param('id')) }))
```

The route of the Ember app reads the post with `this.veneer.take('post')`. See the `veneer`
service in the README of `@veneer-ts/ember`.

## The renderer

`render` and `renderIsland` come from one of two sources. See "Two ways to render" in the
README of `@veneer-ts/ssr`.

- A sidecar in a process of its own: `createSidecarClient()` of `@veneer-ts/ssr/fetch`. Start
  the sidecar with `npx veneer-sidecar dist/ssr/ssr.js`. The client uses `fetch` only, so it
  runs on each runtime of the tests. Give the client the token of the sidecar (`token`), when
  the sidecar has one. See [Security](#security).
- The Ember app in the same process: `createEmberRenderer()` and `createIslandRenderer()` of
  `@veneer-ts/ssr/ember`. The tests do this on Node only.

## API

### `createVeneer(options)`

It gives `{ render, island }`. The options are the options of `createVeneerHost()` in the
README of `@veneer-ts/ssr` ("The core of an adapter"):

| Option           | Default               | Description                                                                                  |
| ---------------- | --------------------- | -------------------------------------------------------------------------------------------- |
| `render`         | (required)            | The `Render` of the Ember app.                                                               |
| `renderIsland`   | none                  | The `RenderIsland`. Without it, `island()` throws.                                           |
| `assets`         | none                  | `{ styles?, scripts?, head?, body? }`: the tags of the app in the document.                  |
| `lang`, `rootId` | none                  | The `lang` of `<html>` and the id of a `<div>` around the body.                              |
| `fallback`       | `true`                | When the renderer is not available, send the page for the browser only. When `false`, throw. |
| `forwardHeaders` | `['accept-language']` | The request headers that go to the renderer.                                                 |
| `logger`         | `console`             | Gets the warning of a fallback: an object with `warn(message)`.                              |

### `veneer.render(c, props?, { status? })`

It renders the page of the request, and gives a `Response`. Return it from the handler.

- The app gets the path and the query of `c.req.url`, the forwarded headers of `c.req.raw` and
  the props. `props` must be a JSON object.
- The response has the document, the status and the headers of the result. It also keeps the
  headers that the handler set with `c.header()`. It is made with `c.newResponse()`.
- A redirect of the app gives a response with the status and a `location` header, for example
  a 302.
- `status` replaces the status of the app, but not the status of a redirect. For example, send
  a form with errors with `{ status: 422 }`.

### `veneer.island(c, name, props?)`

It gives the markup of one island for a page of the host. The markup is HTML: write it into the
page with no escape, for example with `raw()` of `hono/html`.

```js
app.get('/', async c => {
  const card = await veneer.island(c, 'PostCard', { post: await loadLatestPost() })
  return c.html(`<main>${card}</main>`)
})
```

The browser makes the island live with `bootIslands()` of `@veneer-ts/ember`.

## The fallback

The renderer is "not available" when the sidecar does not run, does not answer in the time
limit, answers 5xx, or sends a body that is not JSON. Then Veneer does not fail the request:

- `render()` gives the page for the browser only: the same document with an empty body and the
  state script. The status is 200, or `status`. The app in the browser renders the page from
  the props.
- `island()` gives the markup with an empty body. `bootIslands()` renders it in the browser.
- The `logger` gets one warning for each fallback, for example:

```text
veneer: the renderer is not available (the sidecar answered 500: the render failed). The page /posts/1 renders in the browser only.
```

With `fallback: false`, the error goes to `app.onError()`.

An Ember renderer in the same process is never "not available". An error of the app (for
example in a route template) goes to `app.onError()`.

## Errors

A rejected promise of `render()` or `island()` goes to `app.onError()`. These errors get there:

- `RenderRefusedError`: the sidecar answered 4xx, for example 404 for an island name that the
  renderer does not have. The status of the sidecar is in `error.sidecarStatus`. A 401 tells
  that the client has no token, or that its token is incorrect.
- `UnsafeRedirectError`: the app sent a redirect to a location that is not a path on this site.
- `TypeError`: the props are not a JSON object, or the name of an island is bad.
- An error of the Ember app in the same process.

## Runtimes

`pnpm test:edge` (after `pnpm build`) runs one Hono app on each runtime of the table. The app is
in `tests/runtimes/app.mjs`, and each runtime has an entry next to it. The app uses
`createSidecarClient()` of `@veneer-ts/ssr/fetch`. The real `veneer-sidecar` CLI runs in Node
and renders the small Ember app of `packages/ssr/tests/host/app.ts`.

| Runtime             | Version                | Entry            | How it runs                                                          |
| ------------------- | ---------------------- | ---------------- | -------------------------------------------------------------------- |
| Node                | the Node of the test   | `serve-node.mjs` | `@hono/node-server`                                                  |
| Bun                 | 1.4.4 (npm `bun`)      | `serve-bun.mjs`  | `Bun.serve`                                                          |
| Deno                | 2.9.6 (npm `deno`)     | `serve-deno.mjs` | `Deno.serve`, with `--allow-net=127.0.0.1` and four variables only   |
| workerd             | Miniflare 4.20260730.0 | `worker.mjs`     | An ES module Worker, with no compatibility flag (no `nodejs_compat`) |
| Vercel Edge runtime | `edge-runtime` 4.0.1   | `edge.mjs`       | A service worker script in the Edge VM, with `process.env` only      |

Node, Bun and Deno load the build of the packages from `node_modules`, with no bundle. For
workerd and the Edge runtime, the test bundles the entry with esbuild for the `neutral`
platform. A Node built-in in the graph makes that bundle fail.

On each runtime, the tests prove these points:

- The app runs in that runtime (`Bun.version`, `Deno.version`, the `navigator.userAgent` of
  workerd, the `EdgeRuntime` global). workerd and the Edge runtime have no `Buffer`, `require`
  or `setImmediate`.
- A page and an island have the same bytes as the answers of a Node host.
- The renderer gets the path, the query, the props and `accept-language` only, not `cookie` or
  a private header. A recorder between the app and the sidecar reads what the app sends.
- A status of the app (404) and a redirect (302 and `location`) get to the response.
- A 4xx of the sidecar goes to `app.onError()`.
- When the sidecar does not run, the page and the island fall back, and the logger gets one
  warning for each.
- With the token of a second sidecar, the page and the island render. With no token or an
  incorrect token, the 401 goes to `app.onError()`, and the body does not have the token.

A runtime that is missing makes its tests fail: the tests do not skip it.

On Cloudflare Workers, the URL and the token of the sidecar are bindings of the Worker. Put the
token in the secret store (`wrangler secret put VENEER_TOKEN`), not in `wrangler.toml`. Make the
Veneer of the app at the first request, as `tests/runtimes/worker.mjs` does:

```js
import { Hono } from 'hono'
import { createSidecarClient } from '@veneer-ts/ssr/fetch'
import { createVeneer } from '@veneer-ts/hono'

let veneer
const veneerOf = env =>
  (veneer ??= createVeneer({
    ...createSidecarClient({ url: env.VENEER_URL, token: env.VENEER_TOKEN }),
    assets: { scripts: ['/assets/app.js'] },
  }))

const app = new Hono()
app.get('/posts/:id', async c =>
  veneerOf(c.env).render(c, { post: await loadPost(c.req.param('id')) }),
)
export default app
```

On Deno, give the permission for the host of the sidecar, for example `--allow-net=127.0.0.1`,
and for the variables of the URL and the token (`--allow-env=VENEER_URL,VENEER_TOKEN`).

Not tested:

- A deploy to Cloudflare, Deno Deploy or Vercel, `wrangler`, and the `handle()` of
  `hono/vercel`. The tests bundle with esbuild.
- A sidecar on a different host, and HTTPS. In the tests, the sidecar is on `127.0.0.1`, with
  http. See [Security](#security).
- The time limit of the sidecar client on these runtimes. The tests check a refused connection
  only.
- The Ember renderer in the same process on a runtime that is not Node.

## Security

- The props go into the page as JSON. The browser can read each prop. Do not put a secret in
  the props.
- Only the headers of `forwardHeaders` go to the renderer. Do not forward `cookie` or
  `authorization`: load the data in the handler, and send it as props.
- A redirect of the app must go to a path on this site. A different host throws an
  `UnsafeRedirectError`.
- `assets.head` and `assets.body` go into the page as they are. They must come from a source
  that you trust.
- The sidecar renders for each client that has its token. Start it with a token
  (`--token-file <path>` or `VENEER_SIDECAR_TOKEN`), and give the same token to the client
  (`createSidecarClient({ token })`). On a host that is not a loopback address, the sidecar does
  not start with no token, unless you give `--allow-no-token`. See "The token" in the README of
  `@veneer-ts/ssr`.
- A Worker or an Edge Function in production cannot get to `127.0.0.1` of your server. It gets
  to the sidecar over the network. Put the sidecar behind HTTPS, at a public URL or at a URL of
  a private network, and put the URL and the token in the secret store of the platform. With an
  http URL, the token and the props go on the network as clear text. See "A Worker or an Edge
  Function and the sidecar" in the README of `@veneer-ts/ssr`.

## Tests

`packages/hono/tests/hono.test.ts` sends the requests with `app.request()`. The shared suite of
`packages/ssr/tests/host/suite.ts` runs on it with an Ember renderer in the same process, with
the sidecar client and `createSidecar()` in the same process, and with the `veneer-sidecar` CLI
and the blog app of the tests. The CLI tests need `pnpm build` first. More tests check the
headers of `c.header()`, a HEAD request, and a page through `serve()` of `@hono/node-server`.
`tests/runtimes/runtimes.test.mjs` is the runtime test of [Runtimes](#runtimes).

The tests use Hono 4.13.23 and `@hono/node-server` 2.1.11.

## License

MIT. See [LICENSE](https://github.com/ember-workbench/veneer/blob/main/LICENSE).
