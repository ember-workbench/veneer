# @veneer-ts/express

[Veneer](https://ember-workbench.dev/veneer/) for Express. An Express route loads the data of a page
and gives it to the Ember app as props. The Ember app renders the page on the server, and the
route sends the HTML document. The app in the browser starts from the same props, and does not
fetch the data again.

> Veneer is not released. Do not use this package in production yet.

```bash
pnpm add @veneer-ts/express @veneer-ts/ssr
```

## Without Veneer and with Veneer

Without Veneer, the server sends an empty page. The browser loads the Ember app, and the app
fetches the post from an API route. The user sees no content until the second request ends.

```js
app.get('/posts/:id', (req, res) => res.sendFile(join(dist, 'index.html')))
app.get('/api/posts/:id', async (req, res) => res.json(await loadPost(req.params.id)))
```

With Veneer, the route loads the post one time. The page comes with the HTML of the post, and
the props are in the page for the app in the browser.

```js
import express from 'express'
import { createSidecarClient } from '@veneer-ts/ssr'
import { createVeneer } from '@veneer-ts/express'

const { render, renderIsland } = createSidecarClient({
  url: process.env.VENEER_URL,
  token: process.env.VENEER_TOKEN,
})
const veneer = createVeneer({ render, renderIsland, assets: { scripts: ['/assets/app.js'] } })

const app = express()
app.get('/posts/:id', async (req, res) => {
  await veneer.render(req, res, { post: await loadPost(req.params.id) })
})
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

### `veneer.render(req, res, props?, { status? })`

It renders the page of the request and sends it.

- The app gets `req.originalUrl` (the path and the query), the forwarded headers and the props.
  `props` must be a JSON object.
- It sends the document with the status and the headers of the result, with `res.status()`,
  `res.set()` and `res.send()`.
- A redirect of the app gives `res.redirect(status, location)`, for example a 302.
- `status` replaces the status of the app, but not the status of a redirect. For example, send
  a form with errors with `{ status: 422 }`.
- The promise resolves after the response is sent.

### `veneer.island(req, name, props?)`

It gives the markup of one island for a page of the host. Render the island before
`res.render()`, and give the markup to the template as a local. The markup is HTML: write it
with no escape.

```js
app.get('/', async (req, res) => {
  const post = await loadLatestPost()
  res.render('home', { card: await veneer.island(req, 'PostCard', { post }) })
})
```

The browser makes the island live with `bootIslands()` of `@veneer-ts/ember`.

## The fallback

The renderer is "not available" when the sidecar does not run, does not answer in the time
limit, answers 5xx, or sends a body that is not JSON. Then Veneer does not fail the request:

- `render()` sends the page for the browser only: the same document with an empty body and the
  state script. The status is 200, or `status`. The app in the browser renders the page from
  the props.
- `island()` gives the markup with an empty body. `bootIslands()` renders it in the browser.
- The `logger` gets one warning for each fallback, for example:

```text
veneer: the renderer is not available (the sidecar answered 500: the render failed). The page /posts/1 renders in the browser only.
```

With `fallback: false`, the error goes to the error handlers of Express.

An Ember renderer in the same process is never "not available". An error of the app (for
example in a route template) goes to the error handlers.

## Errors

With Express 5, a rejected promise of a handler goes to the error handlers. These errors get
there:

- `RenderRefusedError`: the sidecar answered 4xx, for example 404 for an island name that the
  renderer does not have. The status of the sidecar is in `error.sidecarStatus`. A 401 tells
  that the client has no token, or that its token is incorrect. The error has no
  `status` or `statusCode` field, so the default error handler of Express answers 500.
- `UnsafeRedirectError`: the app sent a redirect to a location that is not a path on this site.
- `TypeError`: the props are not a JSON object, or the name of an island is bad.
- An error of the Ember app in the same process.

Express 4 does not catch a rejected promise. Give the error to `next`:

```js
app.get('/posts/:id', (req, res, next) => {
  loadPost(req.params.id)
    .then(post => veneer.render(req, res, { post }))
    .catch(next)
})
```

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

`packages/express/tests/express.test.ts` starts the app on port 0 and sends the requests with
`fetch`. The shared suite of `packages/ssr/tests/host/suite.ts` runs on it with an Ember
renderer in the same process, with the sidecar client and `createSidecar()` in the same process,
and with the `veneer-sidecar` CLI and the blog app of the tests. The CLI tests need
`pnpm build` first. More tests send a HEAD request, and check the 500 of the default error
handler.

The tests use Express 5.3.0 on Node 24.11.1. Express 4 is not tested.

## License

MIT. See [LICENSE](https://github.com/ember-workbench/veneer/blob/main/LICENSE).
