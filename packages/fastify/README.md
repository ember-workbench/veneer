# @veneer-ts/fastify

[Veneer](https://ember-workbench.dev/veneer/) for Fastify. A Fastify route loads the data of a page
and gives it to the Ember app as props. The Ember app renders the page on the server, and the
reply sends the HTML document. The app in the browser starts from the same props, and does not
fetch the data again.

> Veneer is not released. Do not use this package in production yet.

```bash
pnpm add @veneer-ts/fastify @veneer-ts/ssr
```

## Without Veneer and with Veneer

Without Veneer, the server sends an empty page. The browser loads the Ember app, and the app
fetches the post from an API route. The user sees no content until the second request ends.

```js
app.get('/posts/:id', (request, reply) => reply.sendFile('index.html'))
app.get('/api/posts/:id', async request => loadPost(request.params.id))
```

With Veneer, the route loads the post one time. The page comes with the HTML of the post, and
the props are in the page for the app in the browser.

```js
import Fastify from 'fastify'
import { createSidecarClient } from '@veneer-ts/ssr'
import { veneer } from '@veneer-ts/fastify'

const { render, renderIsland } = createSidecarClient({
  url: process.env.VENEER_URL,
  token: process.env.VENEER_TOKEN,
})

const app = Fastify({ logger: true })
await app.register(veneer, { render, renderIsland, assets: { scripts: ['/assets/app.js'] } })

app.get('/posts/:id', async (request, reply) =>
  reply.veneer({ post: await loadPost(request.params.id) }),
)
```

The route of the Ember app reads the post with `this.veneer.take('post')`. See the `veneer`
service in the README of `@veneer-ts/ember`.

## The renderer

`render` and `renderIsland` come from one of two sources. See "Two ways to render" in the
README of `@veneer-ts/ssr`.

- A sidecar in a process of its own: `createSidecarClient()` of `@veneer-ts/ssr`. Start the
  sidecar with `npx veneer-sidecar dist/ssr/ssr.js`. Give the client the token of the sidecar
  (`token`), when the sidecar has one. See [Security](#security).
- The Ember app in the same process: `createEmberRenderer()` and `createIslandRenderer()` of
  `@veneer-ts/ssr/ember`.

## API

### The `veneer` plugin

`app.register(veneer, options)` adds `veneer()` and `veneerIsland()` to the reply. The
decorators apply to the app that registers the plugin, as with `fastify-plugin`. Register the
plugin on the root app to use it in each route. The import of `@veneer-ts/fastify` adds the two
methods to the `FastifyReply` type.

The options are the options of `createVeneerHost()` in the README of `@veneer-ts/ssr` ("The
core of an adapter"):

| Option           | Default               | Description                                                                                  |
| ---------------- | --------------------- | -------------------------------------------------------------------------------------------- |
| `render`         | (required)            | The `Render` of the Ember app.                                                               |
| `renderIsland`   | none                  | The `RenderIsland`. Without it, `veneerIsland()` throws.                                     |
| `assets`         | none                  | `{ styles?, scripts?, head?, body? }`: the tags of the app in the document.                  |
| `lang`, `rootId` | none                  | The `lang` of `<html>` and the id of a `<div>` around the body.                              |
| `fallback`       | `true`                | When the renderer is not available, send the page for the browser only. When `false`, throw. |
| `forwardHeaders` | `['accept-language']` | The request headers that go to the renderer.                                                 |
| `logger`         | `reply.log`           | Gets the warning of a fallback: an object with `warn(message)`.                              |

### `reply.veneer(props?, { status? })`

It renders the page of the request and sends it. Return its promise from the handler.

- The app gets `request.url` (the path and the query), the forwarded headers and the props.
  `props` must be a JSON object.
- It sends the document with the status and the headers of the result, with `reply.code()`,
  `reply.headers()` and `reply.send()`.
- A redirect of the app gives `reply.redirect(location, status)`, for example a 302.
- `status` replaces the status of the app, but not the status of a redirect. For example, send
  a form with errors with `{ status: 422 }`.

### `reply.veneerIsland(name, props?)`

It gives the markup of one island for a page of the host. The markup is HTML: write it into the
page with no escape.

```js
app.get('/', async (request, reply) => {
  const card = await reply.veneerIsland('PostCard', { post: await loadLatestPost() })
  return reply.type('text/html').send(`<main>${card}</main>`)
})
```

The browser makes the island live with `bootIslands()` of `@veneer-ts/ember`.

## The fallback

The renderer is "not available" when the sidecar does not run, does not answer in the time
limit, answers 5xx, or sends a body that is not JSON. Then Veneer does not fail the request:

- `reply.veneer()` sends the page for the browser only: the same document with an empty body
  and the state script. The status is 200, or `status`. The app in the browser renders the page
  from the props.
- `reply.veneerIsland()` gives the markup with an empty body. `bootIslands()` renders it in the
  browser.
- The logger of the request (`reply.log`) gets one warning for each fallback, with the id of
  the request. The `logger` option replaces it. For example:

```text
veneer: the renderer is not available (the sidecar answered 500: the render failed). The page /posts/1 renders in the browser only.
```

With `fallback: false`, the error goes to the error handler of Fastify.

An Ember renderer in the same process is never "not available". An error of the app (for
example in a route template) goes to the error handler.

## Errors

A rejected promise of `reply.veneer()` goes to the error handler of Fastify
(`app.setErrorHandler()`). These errors get there:

- `RenderRefusedError`: the sidecar answered 4xx, for example 404 for an island name that the
  renderer does not have. The status of the sidecar is in `error.sidecarStatus`. A 401 tells
  that the client has no token, or that its token is incorrect. The error has no
  `statusCode` or `status` field, so the default error handler of Fastify answers 500.
- `UnsafeRedirectError`: the app sent a redirect to a location that is not a path on this site.
- `TypeError`: the props are not a JSON object, or the name of an island is bad.
- An error of the Ember app in the same process.

## Security

- The props go into the page as JSON. The browser can read each prop. Do not put a secret in
  the props.
- Only the headers of `forwardHeaders` go to the renderer. Do not forward `cookie` or
  `authorization`: load the data in the route, and send it as props.
- A redirect of the app must go to a path on this site. A different host throws an
  `UnsafeRedirectError`.
- `assets.head` and `assets.body` go into the page as they are. They must come from a source
  that you trust.
- The sidecar renders for each client that has its token. Start it with a token
  (`--token-file <path>` or `VENEER_SIDECAR_TOKEN`), and give the same token to the client
  (`createSidecarClient({ token })`). Let it listen on a private address. On a host that is not
  a loopback address, the sidecar does not start with no token, unless you give
  `--allow-no-token`. See "The token" in the README of `@veneer-ts/ssr`.

## Tests

`packages/fastify/tests/fastify.test.ts` sends the requests with `app.inject()`. The shared
suite of `packages/ssr/tests/host/suite.ts` runs on it with an Ember renderer in the same
process, with the sidecar client and `createSidecar()` in the same process, and with the
`veneer-sidecar` CLI and the blog app of the tests. The CLI tests need `pnpm build` first. More
tests check the warning in the log of the request, the decorators on the root app, and the 500
of the default error handler.

The tests use Fastify 5.12.8 on Node 24.11.1. The tests do not use a real port.

## License

MIT. See [LICENSE](https://github.com/ember-workbench/veneer/blob/main/LICENSE).
