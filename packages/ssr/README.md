# @veneer-ts/ssr

Server rendering for [Veneer](https://ember-workbench.dev/veneer/). The host (Rails, Django or Node)
loads the data for a page and sends it to the renderer as props. The renderer runs the Ember
app in Node and answers with the rendered page. The app does not fetch the data again.

> Veneer is not released. Do not use this package in production yet.

## The contract

The contract is JSON, so a Ruby or Python host can send it.

- `RenderRequest`: `{ url, headers, props }`. `url` is a path on the site. Each header name is
  in lower case. `props` is the data that the host loaded for the page.
- `RenderResult`: `{ status, head, body, headers, state }`. `headers` has `location` after a
  redirect (status 302). `state` is `{ url, props }`: put it in the page with `stateScript()`,
  so that the app in the browser starts from the same props.
- `parseRenderRequest(value)` returns a `RenderRequest`, or throws a `RenderRequestError` that
  names the bad field.
- `IslandRequest`: `{ name, props, headers }`. `IslandResult`: `{ status, html }`.
  `parseIslandRequest(value)` is the trust boundary of an island request, as
  `parseRenderRequest` is for a page. See [Islands](#islands).

## The Ember renderer

```js
// app/ssr.js: the entry of the Vite SSR build, or a module that Node runs as it is.
import { createEmberRenderer } from '@veneer-ts/ssr/ember'
import App from './app'

export const render = createEmberRenderer({
  app: () => App.create({ autoboot: false }),
})
```

The renderer boots the app one time. For each request it builds an instance with its own
SimpleDOM document, visits the URL and serializes the head and the body. It follows each
redirect. A URL that no route recognizes gives status 404. A route can set the status: the
request is at `veneer:request` in the owner, and `@veneer-ts/ember` reads it for you.

`RenderResult.head` has each tag that the app writes into `document.head` during the render.
The `<Head>` component of `@veneer-ts/ember` writes the title, the meta tags and the link tags
there.

### Rehydration (`rehydrate: true`)

```js
export const render = createEmberRenderer({ app: createApp, rehydrate: true })
```

With `rehydrate: true`, the renderer boots each instance with `_renderMode: 'serialize'`. The
body then has the serialization markers of Glimmer (comments such as `<!--%+b:0%-->`). In the
browser, `visitWithRehydration()` of `@veneer-ts/ember` boots the app against this DOM and keeps
each node. The README of `@veneer-ts/ember` has the browser side.

- Without Veneer: the browser app renders the page again, and replaces the server HTML.
- With Veneer: the browser app takes over the server DOM. Each node of the server stays the
  same node, and the app is live on it.

`_renderMode` is a private API of ember-source. Veneer supports it on ember-source 7.4.x only:
see "The pin of the rehydration shim" in the README of `@veneer-ts/ember`. Without the option,
the body has no markers, and the bytes are the same as before.

## Islands

An island is one Ember component in a page that Rails or Django renders. The host renders its
own page, and asks the sidecar for the HTML of each island. The browser boots each island with
`bootIslands()` of `@veneer-ts/ember`. An island has no Ember router.

- Without Veneer: the Rails or Django page has an empty element, and the component renders in
  the browser only. The first paint and the search engines do not see it.
- With Veneer: the page has the server HTML of the component, and the props in the page.

### The markup

Each host writes the same bytes:

```html
<div data-veneer-island="NAME">
  <script type="application/json" data-veneer-props>
    PROPS
  </script>
  <div data-veneer-root>BODY</div>
</div>
```

- `NAME` matches `ISLAND_NAME` (`/^[A-Za-z][A-Za-z0-9_.-]*$/`). Each implementation refuses a
  different name, so the name needs no escape.
- `PROPS` is the JSON of the props object, with the escapes of `stateScript()` (`<`, `>`, `&`,
  U+2028 and U+2029).
- `BODY` is the server HTML of the component, or empty when the host falls back.

`islandMarkup({ name, props, body })` is the reference implementation. It throws a `TypeError`
for a bad name, or for props that are not an object. `Veneer.island_markup` (Ruby) and
`veneer_django.island_markup` (Python) give the same bytes.
`tests/fixtures/island-markup.json` has the shared cases. JavaScript puts the integer keys of
an object first (`{"b":1,"1":2}` gives `{"1":2,"b":1}`). The fixtures do not use such keys.

### The island renderer

```js
// app/ssr.js
import { createEmberRenderer, createIslandRenderer } from '@veneer-ts/ssr/ember'
import PostCard from './components/post-card'

export const render = createEmberRenderer({ app: createApp })
export const renderIsland = createIslandRenderer({ islands: { PostCard }, app: createApp })
```

- `createIslandRenderer({ islands, app? })` renders the named component with the props as its
  args into a SimpleDOM element. It returns `{ status: 200, html }` with the full markup.
- With `app`, the renderer boots the app one time, and makes an app instance for each request,
  so a component can use services. Without `app`, each request gets a new empty owner: enough
  for a component that uses no service.
- After each request, the renderer destroys the component and the instance.
- An unknown name throws `IslandNotFoundError`. A name that does not match `ISLAND_NAME` stops
  `createIslandRenderer`.
- The renderer uses `renderComponent` of `@ember/renderer`. Node has no global `Element`, and
  `renderComponent` reads it. The renderer gives Node an `Element` for the time of the
  synchronous render only, and then removes it.
- The component gets the props, not the headers. The island renderer does not register
  `veneer:request`.
- Rehydration is not available for islands: `renderComponent` always uses the client builder
  of Glimmer. The browser replaces the server HTML of the island.

The test app `tests/fixtures/blog-app.mjs` has the island `PostCard`. The props
`{ "post": { "title": "Hi & bye", "tags": ["x", "y"] } }` give this body:

```html
<article class="post-card">
  <h2>Hi &amp; bye</h2>
  <ul class="tags">
    <li>x</li>
    <li>y</li>
  </ul>
</article>
```

## The sidecar

```bash
npx veneer-sidecar dist/ssr/ssr.js --port 4300 --host 127.0.0.1
```

- `POST /render` with a `RenderRequest` gives a `RenderResult`.
- `POST /island` with an `IslandRequest` gives an `IslandResult`, when the module exports
  `renderIsland` next to `render`. Without the export, `/island` gives 404.
- `GET /health` gives `ok`.
- A body that is not JSON, or a bad request, gives 400. A body larger than 1 MB gives 413. An
  error in the render gives 500 (`{ "error": "the render failed" }`), and the sidecar logs it.
- An island name that the renderer does not have gives 404 (`{ "error": "no island NAME" }`).

```bash
curl -X POST http://127.0.0.1:4300/island \
  -d '{ "name": "PostCard", "props": { "post": { "title": "Hi", "tags": ["x"] } } }'
# {"status":200,"html":"<div data-veneer-island=\"PostCard\">...</div>"}
```

`VENEER_PORT` and `VENEER_HOST` set the defaults of `--port` and `--host`.
`createSidecar({ render, renderIsland?, functions?, token? })` gives the same server, for a Node
host.

### JS server functions for a Ruby, Python or PHP host

A Ruby, Python or PHP host can call a server function that is written in TypeScript. The sidecar
runs it.

```bash
npx veneer manifest app/js-functions.ts --runtime js --out js-functions.json
npx veneer-sidecar dist/ssr/ssr.js --functions app/js-functions.ts --token-file /run/secrets/veneer-token
```

- `--functions <module>` loads the module and serves `POST /function` for each export that
  `serverFunction` made. The wire name is the export name in kebab case, as `veneer manifest`
  writes it. A module with no server function, or with a schema that the manifest cannot have,
  stops the CLI with code 2. Without `--functions`, `/function` gives 404.
- `--functions` needs a token (see "The token"), also on a loopback address and also with
  `--allow-no-token`. The function trusts the `context` of the body, for example the user. Without
  a token, each process that can connect could call a function as any user. With no token, the
  CLI stops with code 2, and `createSidecar({ functions })` throws a `TypeError`.
- `veneer manifest --runtime js` writes the entries with `"runtime": "js"`. The host merges them
  into the manifest of its own functions, and sends each call of a `js` function to the sidecar.
- The host does each check of the contract first (the Origin or the CSRF token, the name, the
  body and the schema). Then it posts the body
  `{ "name": "echo-js", "args": { "post-id": 3 }, "context": { "user": "ann" } }`, with the
  token and `Content-Type: application/json`. The args are the checked args, in kebab case.
  `context` is a JSON object that the app gives.
- The sidecar checks the token, the size and the JSON first, as for `/render`. A body that is not
  an object with only `name` (a string), `args` (an object) and `context` (an object) gives 400
  (`{ "error": "…" }`).
- Then the sidecar does the steps of the contract again: a name that it does not have gives 404,
  args that the schema refuses give 422 with the fields, an error of the function or a value that
  the result schema refuses gives 500 `failed`, and a pass gives 200. The body has the bytes of
  `functionResultJson`. The function gets `run(args, { context, refresh, signal })`, with camel
  case keys, as on a Node host.
- `--function-timeout <ms>` (`functionTimeoutMs`, default 10000) is the time limit of one call.
  After it, `signal` aborts, the answer is 500 `failed` and `onError` gets the error.
- `--max-functions <n>` (`maxRunningFunctions`, default 8) is the most calls that run at one time.
  Over it, the answer is 503 (`{ "error": "busy" }`) and `onError` gets one error. A call holds
  its place until its function ends, also after its time limit.
- Each limit is a whole number from 1 to 2147483647. A different value stops the CLI with code 2,
  and `createSidecar` throws a `TypeError`.
- A function must obey `signal`: give it to `fetch` or to the database client, or check
  `signal.aborted` between the steps of the work. A function that does not obey it runs on after
  the time limit, and holds its place. The time limit does not stop CPU work that holds the event
  loop: while that work runs, the sidecar cannot answer a request.
- On a Node host (`createFunctionHandler`), `signal` is the `signal` of the `Request`. On Hono and
  Next.js, it aborts when the runtime aborts the request, for example when the client closes the
  connection. The Express, Fastify and NestJS adapters give a `Request` with no signal: it never
  aborts.
- The host gives the client the answer of the sidecar for 200, 404, 422 and 500. Each other
  answer, a refused connection or a timeout gives the client 500 `failed`.
  `tests/fixtures/function-forward.json` has the cases of the sidecar and of a host.

### The token

With a token, each request to the sidecar but `GET /health` must have the header
`Authorization: Bearer TOKEN`. Use a token of 32 or more visible ASCII characters, with no space.
For example:

```bash
openssl rand -hex 32 > /run/secrets/veneer-token
npx veneer-sidecar dist/ssr/ssr.js --host 10.0.0.5 --token-file /run/secrets/veneer-token

# Or with the env var:
VENEER_SIDECAR_TOKEN="$(cat /run/secrets/veneer-token)" npx veneer-sidecar dist/ssr/ssr.js
```

- The sidecar reads the token from the file of `--token-file`, or else from the env var
  `VENEER_SIDECAR_TOKEN`. The CLI removes the spaces and line breaks at the start and at the end
  of the file. An empty env var gives no token.
- There is no `--token` option: the process list (`ps`) shows the arguments of each process to
  each user of the computer. The CLI stops (code 2) when it gets `--token`.
- A missing or incorrect token gives 401, with the header `WWW-Authenticate: Bearer` and the body
  `{ "error": "unauthorized" }`. The answer does not tell if the token is missing or incorrect.
  The sidecar checks the token before the path, the method and the body.
- The sidecar compares the SHA-256 digests of the two tokens with `crypto.timingSafeEqual`. So
  the time of the compare does not tell how many characters of a token are correct.
- `GET /health` does not need the token: a load balancer or an orchestrator can check the sidecar.
- The CLI removes `VENEER_SIDECAR_TOKEN` from `process.env` before it loads the module of the app.
  So the app and its child processes do not get the token from the env. The renderer never gets
  the `Authorization` header. The sidecar does not log the token.
- A token that is too short, or that has a character that is not visible ASCII, stops the CLI
  with code 2. The message does not show the token. `createSidecar` throws a `TypeError`.

### The loopback rule

Without a token, the sidecar renders for each computer that can connect to it. So the CLI does
not start with no token on a host that is not a loopback address (`127.0.0.0/8`, `::1` or
`localhost`). For example, `--host 0.0.0.0` in a container needs a token. The CLI then stops with
code 2 and tells you what to do.

To start with no token on such a host, for example on a private network that you trust, add
`--allow-no-token`. The CLI then writes a warning to stderr: each computer that can connect can
render, and the HTML can show the props and the data that the app reads. The rule is in the CLI
only: `createSidecar` does not know the address that you give to `listen()`. `--allow-no-token`
does not start the server functions: `--functions` always needs a token.

### An error in a route template

Ember renders a route in the run loop, after `instance.visit()` has its result. One run loop
renders the instances of all requests. So an error in a route template does not reject
`visit()`. With no `onerror`, it is an uncaught exception, and the Node process stops.

The renderer catches the error in the renderer of each app instance, and the request that threw
it rejects: the sidecar answers 500 and keeps running. Requests that run at the same time keep
their own errors. The renderer sets an Ember `onerror` that drops these render errors. It gives
each other error to the `onerror` of the app, or throws it, as Ember does with no `onerror`.

This uses two private APIs of ember-source 7.4.2: `setOnerror` in
`@ember/-internals/error-handling`, and `RendererState#renderRoots` in
`dist/dev/packages/shared-chunks/index-CIxO0NXy.js`. On a version without `renderRoots`, a
render error stops the process again. An error in an island render gives 500 on each version,
because `renderComponent` throws at once.

## Node hosts

The adapters for Express, Fastify, Hono, NestJS and Next.js (`@veneer-ts/express` and the
others) use the functions of this section. You can also use them to write an adapter for a
different framework. They use Web APIs only (`fetch`, `Headers`, `AbortSignal`), and no Node
API. `@veneer-ts/ssr/fetch` exports them for a runtime with no Node API: see
[Runtimes with no Node API](#runtimes-with-no-node-api).

### Two ways to render

A Node host gives a `Render` and a `RenderIsland` to its adapter:

```js
// 1. In the same process, with the Ember renderer.
import { createEmberRenderer, createIslandRenderer } from '@veneer-ts/ssr/ember'

const render = createEmberRenderer({ app: createApp })
const renderIsland = createIslandRenderer({ islands: { PostCard }, app: createApp })
```

```js
// 2. With a sidecar in a process of its own (`npx veneer-sidecar dist/ssr/ssr.js`).
import { createSidecarClient } from '@veneer-ts/ssr'

const { render, renderIsland } = createSidecarClient({ url: 'http://127.0.0.1:4300' })
```

- In the same process, an error of the app (for example in a route template) goes to the error
  path of the framework. The renderer is never "not available", so there is no fallback.
- With the sidecar, the same error gives a 500 of the sidecar. The adapter then sends the page
  for the browser only (the fallback), as Rails and Django do.

### The sidecar client

`createSidecarClient({ url?, timeout?, fetch?, token? })` gives
`{ render, renderIsland, healthy }`.
It is the Node form of `Veneer::Client` (Rails) and `veneer_django.client` (Django).

| Option    | Default                 | Description                                                           |
| --------- | ----------------------- | --------------------------------------------------------------------- |
| `url`     | `http://127.0.0.1:4300` | The URL of the sidecar (`DEFAULT_SIDECAR_URL`). An http or https URL. |
| `timeout` | `2000`                  | The time limit of each request, in milliseconds.                      |
| `fetch`   | the global `fetch`      | The fetch function.                                                   |
| `token`   | none                    | The token of the sidecar. The client sends `Authorization: Bearer`.   |

- `render(request)` posts to `POST /render`. `renderIsland(request)` posts to `POST /island`.
  `healthy()` is true when `GET /health` answers 200. It does not throw.
- A 4xx answer throws a `RenderRefusedError` with the message of the sidecar. The status of the
  sidecar is in `error.sidecarStatus`. The error has no `status` field: an Express or Fastify
  error handler sends the `status` of an error to the browser, and the browser must get 500.
- A refused connection, the time limit, a 5xx answer, a body that is not JSON, and an answer
  that does not keep the contract throw a `RendererUnavailableError`. The message tells the
  cause, for example `the sidecar answered 500: the render failed`.
- A 401 answer also throws a `RenderRefusedError`, so the adapter does not send the fallback.
  The message tells that the client has no token, or that its token is incorrect.
- `renderIsland` throws a `TypeError` for a bad name or for props that are not an object. Then
  it sends no request.
- With a token, each request has the header `Authorization: Bearer TOKEN`, also `GET /health`.
  An empty token gives no header. A token with a character that is not visible ASCII throws a
  `TypeError` at once. No message of an error has the token.
- `isRendererUnavailable(error)` reads the name of the error, not its class: a Vite SSR bundle
  can have its own copy of the class.

The client does not read `VENEER_URL` or `VENEER_TOKEN`. Give it the URL and the token:

```js
const client = createSidecarClient({
  url: process.env.VENEER_URL,
  token: process.env.VENEER_TOKEN,
})
```

If your runtime sends `fetch` through an HTTP proxy, add the sidecar host to `NO_PROXY`: the
props must not go through a proxy.

### The page document

`pageHtml(page, options?)` gives the full HTML document of a `RenderResult`, with the shape of
the layout of the Rails gem. These are the bytes, with one line for each part:

```text
<!DOCTYPE html>
<html lang="{LANG}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    {HEAD}
    <link rel="stylesheet" href="{STYLE}">
    <script type="module" src="{SCRIPT}"></script>
    {ASSETS.HEAD}
  </head>
  <body><div id="{ROOT}">{BODY}</div>{STATE}{ASSETS.BODY}</body>
</html>
```

| Option           | Description                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `assets.styles`  | The URLs of the style sheets. Each URL gives a `<link rel="stylesheet">` in the `<head>`.                                            |
| `assets.scripts` | The URLs of the module scripts. Each URL gives a `<script type="module">` in the `<head>`.                                           |
| `assets.head`    | More HTML for the end of the `<head>`, as it is.                                                                                     |
| `assets.body`    | More HTML for the end of the `<body>`, after the state script, as it is.                                                             |
| `lang`           | The `lang` attribute of `<html>`. Without it, `<html>` has no `lang`, as in Rails and Django.                                        |
| `rootId`         | The id of a `<div>` around the body. Without it, the body goes directly in `<body>` (Rails). The Django template uses `veneer-root`. |

- `{HEAD}` is `result.head`, `{BODY}` is `result.body` and `{STATE}` is
  `stateScript(result.state)`.
- An empty part has no line. The body is on one line, with no space between the parts: when
  `<body>` is the root element, the app gets no text node of its own.
- The attributes escape `&`, `"`, `<` and `>`. The HTML of the result and of `assets.head` and
  `assets.body` goes into the page as it is: it must come from a source that you trust.
- `fallbackPageHtml(state, options?)` is the page for the browser only: no head HTML, an empty
  body (the root element stays) and the state script with the props.
- `tests/fixtures/page-html.json` has the shared cases, so a host in a different language can
  make the same bytes.

### The forwarded headers

`forwardedHeaders(headers, names?)` gives the request headers that the renderer gets: each
header of `names` that the request has, with the name in lower case. The default of `names` is
`DEFAULT_FORWARD_HEADERS`, `['accept-language']`: the list of Rails and Django. `headers` is a Web
`Headers` or the headers object of Node. A header with more than one value gives the values
joined with `, `. Do not forward `cookie` or `authorization`: load the data in the host and send
it as props.

### The core of an adapter

`createVeneerHost(options)` is the part of each Node adapter that does not know the framework.
It gives `page(request)` and `island(call)`. Each adapter takes the same options:

| Option           | Default               | Description                                                                                  |
| ---------------- | --------------------- | -------------------------------------------------------------------------------------------- |
| `render`         | (required)            | The `Render`: the Ember renderer, or `createSidecarClient().render`.                         |
| `renderIsland`   | none                  | The `RenderIsland`. Without it, an island throws.                                            |
| `assets`         | none                  | The tags of the app in the document. See [The page document](#the-page-document).            |
| `lang`, `rootId` | none                  | The `lang` of `<html>` and the id of the root element.                                       |
| `fallback`       | `true`                | When the renderer is not available, send the page for the browser only. When `false`, throw. |
| `forwardHeaders` | `['accept-language']` | The request headers that go to the renderer.                                                 |
| `logger`         | `console`             | Gets the warning of a fallback: an object with `warn(message)`.                              |

`page({ url, headers, props?, status?, logger? })`:

- `url` is the path and the query of the request. `props` is a JSON object. The renderer gets
  the JSON form of the props (`JSON.parse(JSON.stringify(props))`), the same props that the
  browser reads from the state script. For example, a `Date` becomes its ISO string.
- When `url` is not a path on this site (`//host/x`, `/\host`, a space or a control character),
  it gives 404 with `content-type: text/plain; charset=utf-8` and the text `Not Found`. It
  sends no request to the renderer and gives no props answer, as the Rails, Django and Laravel
  hosts do.
- It gives `{ redirect: false, status, headers, html }`: the document of `pageHtml()`, the
  status of the result (or `status`), and the headers of the result with
  `content-type: text/html; charset=utf-8` and `vary: Accept`.
- When the Accept header of the request asks for the props (`wantsProps()`: the type
  `application/vnd.veneer.props+json`), it sends no request to the renderer and does not use
  the fallback. It gives the props-only answer, `propsAnswer({ url, props }, status)`: `html` is
  the JSON of the state (the bytes of the text of the state script), with status 200 (or
  `status`) and the headers `content-type: application/json`, `cache-control: no-store` and
  `vary: Accept`. The Ember app does not run, so a redirect or `setStatus()` of an Ember route
  does not apply to this answer. A redirect of the host action stays a redirect. A Node host has
  no CSRF token. The client of `@veneer-ts/ember` sends this request after a server function
  asks for a refresh. `tests/fixtures/props-answers.json` has the cases, and each Node adapter
  runs them (`tests/host/props-suite.ts`).
- When the request has the form cookie of a form post that failed (see
  [Form posts](#form-posts)), the render request gets its `form`, the state of the page and the
  props-only answer get it after `props`, and each answer deletes the cookie with
  `FORM_COOKIE_DELETE`. A bad cookie gives no `form`, and the answer deletes it too. Give
  `secure: true` to `page()` for an HTTPS request: the page then reads only the
  `__Host-veneer-form` cookie and deletes it with `FORM_COOKIE_DELETE_SECURE`. On HTTP, the page
  reads only the `veneer-form` cookie.
- A result with a 3xx status and a `location` is a redirect. It gives
  `{ redirect: true, status, headers, location }`. `status` does not apply to a redirect. A
  location that is not a path on this site (`https://host/`, `//host`, `/\host`) throws an
  `UnsafeRedirectError`.
- When the renderer throws a `RendererUnavailableError` and `fallback` is on, it gives the page
  for the browser only, with status 200 (or `status`), and logs a warning:
  `veneer: the renderer is not available (CAUSE). The page URL renders in the browser only.`
- It throws each other error, for example a `RenderRefusedError`, or an error of the app in the
  same process.

`island({ name, props?, headers, logger? })` gives the markup of the island. A bad name throws a
`TypeError`, and no request goes to the renderer. When the renderer is not available, it gives
the markup with an empty body and logs a warning.

### Form posts

`createFunctionHandler` (each Node adapter uses it) also takes a form post of `<ServerForm>`
(`@veneer-ts/ember`): `POST /_veneer/fn/<name>` with
`Content-Type: application/x-www-form-urlencoded`. The checks come in this order: the Origin
(403), the size (413), the form body (400), the name (404), the args (422), then the function
(500). `tests/fixtures/form-calls.json` has the cases, and each Node adapter runs the cases for
an origin host (`tests/functions/suite.ts`).

- A Node host has no CSRF token, so the Origin protects a form post. The Origin must be the
  site or an origin of `allowedOrigins`. A request with no Origin gets 403. A plain HTML form
  cannot send `Veneer-Function`, so a form body does not need it. So an origin of
  `allowedOrigins` can send a form post with no CORS preflight. Add only the origins that you
  trust.
- The host makes the args from the fields with the args schema (`formArgs`): a field name is a
  key in kebab case (`post-id`), with a dot for a nested object (`author.name`). It drops each
  field whose name starts with `_veneer_`.
- With `Veneer-Function: 1` (`<ServerForm>` with JavaScript), the answer is the JSON of a call
  (200, 422 or 500).
- With no `Veneer-Function` header (a form with no JavaScript), the answer is a 303 to the path
  of the `_veneer_return` field (`returnPath`: a path on this site, else `/`). After a 422 or a
  500, the 303 sets the form cookie (`formCookie`) with the error and the text of the fields,
  for 60 seconds. On HTTP, the cookie is `veneer-form`. On HTTPS, the cookie is
  `__Host-veneer-form` with `Secure`, so a subdomain cannot set it. The text of a password field
  (`password`, `current-password`, `user.password`) is not in the cookie. The next page reads the
  cookie (see `page()` above).
- An integer text of more than 17 characters stays text, so the schema check refuses it.
- `multipart/form-data` gets 415: there are no file uploads.
- A page with `Referrer-Policy: no-referrer` makes the browser send `Origin: null` with a form
  post ([the Fetch standard](https://fetch.spec.whatwg.org/#serializing-a-request-origin)). The
  host refuses it (403). Use a different policy, for example the default
  `strict-origin-when-cross-origin`, on a page with a form.
- Put the middleware of the functions before each body parser of the app, also before
  `express.urlencoded()`: it reads the body itself, with the 64 KB limit.

### Runtimes with no Node API

`@veneer-ts/ssr/fetch` has each export of the root entry, but `createSidecar`. It imports no Node
built-in, directly or through a different module. So it loads in Deno, Cloudflare Workers and
the Vercel Edge runtime, and also in Node and Bun. `@veneer-ts/hono` and `@veneer-ts/next` import
it, not the root entry.

```js
import { createSidecarClient, createVeneerHost } from '@veneer-ts/ssr/fetch'
```

The root entry also exports `createSidecar`, which imports `node:http`. A bundler resolves each
import before it removes the code that the app does not use. So a Worker build of the root entry
fails, also when the host uses the sidecar client only. In a host for such a runtime, import
`@veneer-ts/ssr/fetch`. The Ember renderer (`@veneer-ts/ssr/ember`) is tested in Node only: on a
different runtime, use the sidecar client, and run the sidecar in Node.

Two tests check this. Run `pnpm build` before each one.

- `tests/fetch-entry.test.ts` (Vitest) bundles the build of `@veneer-ts/ssr/fetch`,
  `@veneer-ts/hono` and `@veneer-ts/next` with esbuild for the `neutral` platform. It fails when a
  module of the graph imports a Node built-in (`node:http` or `http`).
- `pnpm test:edge` runs a host app in each runtime of the table below. The app uses the sidecar
  client, and the real `veneer-sidecar` CLI (in Node) renders the small app of
  `tests/host/app.ts`. The harness is `tests/runtimes/harness.mjs`.

| Runtime             | Version                        | The app in the test                                                          |
| ------------------- | ------------------------------ | ---------------------------------------------------------------------------- |
| Node                | the Node of the test (24.11.1) | Hono on `@hono/node-server`                                                  |
| Bun                 | 1.4.4 (npm `bun`)              | Hono on `Bun.serve`                                                          |
| Deno                | 2.9.6 (npm `deno`)             | Hono on `Deno.serve`, with `--allow-net=127.0.0.1` and four variables only   |
| workerd             | Miniflare 4.20260730.0         | Hono as an ES module Worker, with no compatibility flag (no `nodejs_compat`) |
| Vercel Edge runtime | `edge-runtime` 4.0.1           | Hono as a service worker script, and the route handlers of `@veneer-ts/next` |

For each runtime, the tests prove these points:

- The app runs in that runtime: it gives `Bun.version`, `Deno.version`, the `navigator.userAgent`
  of workerd, or the `EdgeRuntime` global. workerd and the Edge runtime have no `Buffer`,
  `require` or `setImmediate`.
- A page and an island have the same bytes as the answers of a Node host.
- The renderer gets the path, the query, the props and `accept-language` only. The request to
  the app also has `cookie` and a private header. A recorder between the app and the sidecar
  reads what the app sends.
- A status of the app (404) and a redirect (302 and `location`) get to the response.
- A 4xx of the sidecar goes to the error path of the framework.
- When the sidecar does not run, the page and the island fall back, and the logger gets one
  warning for each.
- A second sidecar needs a token. With the token, the page and the island render. With no token
  or an incorrect token, the 401 goes to the error path of the framework (500, no fallback), and
  the body does not have the token.

A runtime that is missing makes its tests fail: the tests do not skip it. Each runtime is an
exact devDependency of the root package.json.

Not tested:

- A deploy to Cloudflare, Deno Deploy or Vercel, and the build tools of these platforms
  (`wrangler`, `next build`). The tests bundle with esbuild.
- A sidecar on a different host, and HTTPS. In the tests, the sidecar is on `127.0.0.1`, with
  http.
- The time limit of the sidecar client on these runtimes. The tests check a refused connection
  only.
- The Ember renderer on a runtime that is not Node, and other runtimes (Netlify Edge Functions,
  Fastly Compute).

### A Worker or an Edge Function and the sidecar

A Worker or an Edge Function in production cannot get to `127.0.0.1` of your server. Run the
sidecar in Node on a server that the function can get to, and give the sidecar a token:

1. Make a token (`openssl rand -hex 32`). Give it to the sidecar with `--token-file` or
   `VENEER_SIDECAR_TOKEN`.
2. Put the sidecar behind HTTPS: a reverse proxy or a load balancer with TLS, at a public URL or
   at a URL of a private network that the platform can get to (for example Cloudflare Tunnel, or
   a private network of your cloud). The sidecar itself uses http only. With an http URL, the
   token and the props go on the network as clear text.
3. Put the URL and the token in the secret store of the platform, not in the code:
   `wrangler secret put VENEER_TOKEN` for Cloudflare Workers, an environment variable of the
   type "Sensitive" for Vercel, an environment variable of the project for Deno Deploy (read it with `Deno.env.get`).
4. Give them to the client: `createSidecarClient({ url: env.VENEER_URL, token: env.VENEER_TOKEN })`
   in a Worker, or `process.env.VENEER_TOKEN` in a Vercel Edge Function.

The load balancer can check `GET /health` with no token.

## Ember in Node with no bundle

`node --import @veneer-ts/ssr/register app.js` installs Node module hooks. They resolve the bare
Ember names (`@ember/application`) to the files of `ember-source`, as Embroider does in a build.
The CLI installs them too. Use them in development and in tests. In production, load a Vite SSR
bundle.

## Speed

`pnpm --filter @veneer-ts/ssr bench` renders the blog app of the tests. On Node 24.11.1, with
1,000 requests one after the other: mean 1.87 ms, p50 1.54 ms, p95 4.13 ms, p99 6.09 ms. The
first request (with the boot) is 32 ms. The heap is 16 MB.

## License

MIT. See [LICENSE](https://github.com/ember-workbench/veneer/blob/main/LICENSE).
