# @veneer-ts/next

[Veneer](https://ember-workbench.dev/veneer/) for Next.js. A route handler of the App Router loads the
data of a page and gives it to the Ember app as props. The Ember app renders the page on the
server, and the route handler returns the HTML document. The app in the browser starts from the
same props, and does not fetch the data again.

Use it to serve the Ember pages of an app from a Next.js app, next to its React pages. The
adapter uses the Web `Request` and `Response` of route handlers only. It does not import `next`.
It imports `@veneer-ts/ssr/fetch`, which imports no Node API, so a route handler can use the
Node.js runtime or the Edge runtime: see [Runtimes](#runtimes).

> Veneer is not released. Do not use this package in production yet.

```bash
pnpm add @veneer-ts/next @veneer-ts/ssr
```

## Without Veneer and with Veneer

Without Veneer, Next.js sends an empty page for the Ember app. The browser loads the app, and
the app fetches the post from an API route. The user sees no content until the second request
ends.

```ts
// app/api/posts/[id]/route.ts
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return Response.json(await loadPost((await params).id))
}
```

With Veneer, the route handler loads the post one time. The page comes with the HTML of the
post, and the props are in the page for the app in the browser.

```ts
// lib/veneer.ts
import { createSidecarClient } from '@veneer-ts/ssr/fetch'
import { createVeneer } from '@veneer-ts/next'

const { render, renderIsland } = createSidecarClient({
  url: process.env.VENEER_URL,
  token: process.env.VENEER_TOKEN,
})
export const veneer = createVeneer({ render, renderIsland, assets: { scripts: ['/ember/app.js'] } })
```

```ts
// app/posts/[id]/route.ts
import { veneer } from '@/lib/veneer'

export const GET = veneer.page<Request, { params: Promise<{ id: string }> }>(
  async (request, { params }) => ({ post: await loadPost((await params).id) }),
)
```

The route of the Ember app reads the post with `this.veneer.take('post')`. See the `veneer`
service in the README of `@veneer-ts/ember`. A route handler does not use the layouts of the
app: the Ember page is the full document.

## The renderer

`render` and `renderIsland` come from one of two sources. See "Two ways to render" in the
README of `@veneer-ts/ssr`.

- A sidecar in a process of its own: `createSidecarClient()` of `@veneer-ts/ssr/fetch`. Start
  the sidecar with `npx veneer-sidecar dist/ssr/ssr.js`. Use it with the Edge runtime. Give the
  client the token of the sidecar (`token`), when the sidecar has one. See
  [Security](#security).
- The Ember app in the same process: `createEmberRenderer()` and `createIslandRenderer()` of
  `@veneer-ts/ssr/ember`. This is not tested in a Next.js server.

## API

### `createVeneer(options)`

It gives `{ render, page, island }`. The options are the options of `createVeneerHost()` in the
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

### `veneer.page(load?)`

It gives a route handler (`GET`) that renders the page of the request. `load` gets the
arguments of the route handler: the request, and the context with `params`. It gives the props,
or a promise of them. Without `load`, the props are `{}`. The types `R` and `C` of
`page<R, C>()` are the types of the request and of the context.

### `veneer.render(request, props?, { status? })`

It renders the page of a `Request` (or a `NextRequest`), and gives a `Response`. Use it in a
route handler of your own.

- The app gets the path and the query of `request.url`, the forwarded headers and the props.
  `props` must be a JSON object.
- The response has the document, the status and the headers of the result.
- A redirect of the app gives a response with the status and a `location` header, for example
  a 302.
- `status` replaces the status of the app, but not the status of a redirect. For example, send
  a form with errors with `{ status: 422 }`.

```ts
// app/posts/new/route.ts
export async function POST(request: Request) {
  const form = await validate(await request.formData())
  if (form.errors) return veneer.render(request, { form }, { status: 422 })
  return Response.redirect(new URL(`/posts/${form.id}`, request.url), 303)
}
```

### `veneer.island(name, props?, { headers? })`

It gives the markup of one island. `headers` are the request headers: `request.headers` in a
route handler, or `await headers()` of `next/headers` in a Server Component. Only the forwarded
headers go to the renderer. Without `headers`, the renderer gets no header.

```tsx
// app/page.tsx: a React page with one Ember island. This is not tested.
import { headers } from 'next/headers'
import { veneer } from '@/lib/veneer'

export default async function Home() {
  const post = await loadLatestPost()
  const card = await veneer.island('PostCard', { post }, { headers: await headers() })
  return <main dangerouslySetInnerHTML={{ __html: card }} />
}
```

The browser makes the island live with `bootIslands()` of `@veneer-ts/ember`.

## The fallback

The renderer is "not available" when the sidecar does not run, does not answer in the time
limit, answers 5xx, or sends a body that is not JSON. Then Veneer does not fail the request:

- `render()` and `page()` give the page for the browser only: the same document with an empty
  body and the state script. The status is 200, or `status`. The app in the browser renders the
  page from the props.
- `island()` gives the markup with an empty body. `bootIslands()` renders it in the browser.
- The `logger` gets one warning for each fallback, for example:

```text
veneer: the renderer is not available (the sidecar answered 500: the render failed). The page /posts/1 renders in the browser only.
```

With `fallback: false`, the route handler throws.

An Ember renderer in the same process is never "not available". An error of the app (for
example in a route template) makes the route handler throw.

## Errors

When a route handler throws, Next.js answers 500. These errors make the promise reject:

- `RenderRefusedError`: the sidecar answered 4xx, for example 404 for an island name that the
  renderer does not have. The status of the sidecar is in `error.sidecarStatus`. A 401 tells
  that the client has no token, or that its token is incorrect.
- `UnsafeRedirectError`: the app sent a redirect to a location that is not a path on this site.
- `TypeError`: the props are not a JSON object, or the name of an island is bad.
- An error of the Ember app in the same process.

## Runtimes

The Node.js runtime is the default runtime of a route handler. To use the Edge runtime, export
`runtime` from the route file
([route segment config](https://nextjs.org/docs/app/api-reference/file-conventions/route-segment-config#runtime)),
and use the sidecar client:

```ts
// app/posts/[id]/route.ts
import { veneer } from '@/lib/veneer'

export const runtime = 'edge'
export const GET = veneer.page<Request, { params: Promise<{ id: string }> }>(
  async (request, { params }) => ({ post: await loadPost((await params).id) }),
)
```

`pnpm test:edge` (after `pnpm build`) runs the route handlers of this package in the Vercel Edge
runtime (`edge-runtime` 4.0.1): the VM that `next dev` and `next start` use for the Edge
runtime. The test is `tests/runtimes/edge.test.mjs`, and the app is `tests/runtimes/edge.mjs`.

- esbuild bundles the handlers for the `neutral` platform. A Node built-in in the graph makes
  the bundle fail. As the edge compiler of Next.js does, the bundle replaces
  `process.env.NEXT_RUNTIME` with `"edge"` (`next/dist/build/define-env.js`).
- As the edge sandbox of Next.js does, the VM gets a `process` object with `env` only
  (`next/dist/server/web/sandbox/context.js`). It has no `Buffer`, `require` or `setImmediate`:
  a test checks this.
- The handlers get a `NextRequest` and the context `{ params }`, as the App Router gives them.
  The real `veneer-sidecar` CLI runs in Node and renders the small Ember app of
  `packages/ssr/tests/host/app.ts`.

The tests prove that a page and an island have the same bytes as the answers of a Node host.
They also prove that the renderer gets `accept-language` only (not `cookie`), that a 404 and a
redirect (302 and `location`) get to the response, that a 4xx of the sidecar makes the handler
throw, and that the page and the island fall back when the sidecar does not run. With the token
of a second sidecar, the page and the island render. With no token or an incorrect token, the
401 makes the handler throw, and the body does not have the token.

Not tested: `next build`, a Next.js server, a deploy to Vercel, a sidecar behind HTTPS, and the
Ember renderer in the same process on the Edge runtime. A Vercel Edge Function cannot get to
`127.0.0.1` of your server: see [Security](#security).

## Security

- The props go into the page as JSON. The browser can read each prop. Do not put a secret in
  the props.
- Only the headers of `forwardHeaders` go to the renderer. Do not forward `cookie` or
  `authorization`: load the data in the route handler, and send it as props.
- A redirect of the app must go to a path on this site. A different host throws an
  `UnsafeRedirectError`.
- `assets.head` and `assets.body` go into the page as they are. They must come from a source
  that you trust.
- The sidecar renders for each client that has its token. Start it with a token
  (`--token-file <path>` or `VENEER_SIDECAR_TOKEN`), and give the same token to the client
  (`createSidecarClient({ token })`). On a host that is not a loopback address, the sidecar does
  not start with no token, unless you give `--allow-no-token`. See "The token" in the README of
  `@veneer-ts/ssr`.
- An Edge Function in production cannot get to `127.0.0.1` of your server. It gets to the
  sidecar over the network. Put the sidecar behind HTTPS, at a public URL or at a URL of a
  private network. Put `VENEER_URL` and `VENEER_TOKEN` in the environment variables of the
  Vercel project, with the type "Sensitive", not in the code. With an http URL, the token and
  the props go on the network as clear text. See "A Worker or an Edge Function and the sidecar"
  in the README of `@veneer-ts/ssr`.

## Tests

`packages/next/tests/next.test.ts` calls the route handlers with a `NextRequest` of
`next/server`, as the App Router does: an island handler, a page with the status 422, and a
catch-all page. When a handler throws, the test answers 500, as Next.js does. The shared suite
of `packages/ssr/tests/host/suite.ts` runs on it with an Ember renderer in the same process,
with the sidecar client and `createSidecar()` in the same process, and with the
`veneer-sidecar` CLI and the blog app of the tests. The CLI tests need `pnpm build` first. More
tests check the `params` of `page()`, a plain Web `Request`, and an island with no headers.

`tests/runtimes/edge.test.mjs` runs the handlers in the Edge runtime: see
[Runtimes](#runtimes).

The tests use `NextRequest` of Next.js 16.5.0. They do not start a Next.js server, and they do
not run `next build`. The island in a Server Component is not tested.

## License

MIT. See [LICENSE](https://github.com/ember-workbench/veneer/blob/main/LICENSE).
