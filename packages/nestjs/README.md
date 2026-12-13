# @veneer-ts/nestjs

[Veneer](https://ember-workbench.dev/veneer/) for NestJS. A controller loads the data of a page and
gives it to the Ember app as props. The Ember app renders the page on the server, and the
controller sends the HTML document. The app in the browser starts from the same props, and does
not fetch the data again.

> Veneer is not released. Do not use this package in production yet.

```bash
pnpm add @veneer-ts/nestjs @veneer-ts/ssr
```

The package is for the Express platform of Nest (`@nestjs/platform-express`).

## Without Veneer and with Veneer

Without Veneer, the server sends an empty page (for example with `ServeStaticModule`). The
browser loads the Ember app, and the app fetches the post from an API route. The user sees no
content until the second request ends.

```ts
@Controller('api/posts')
export class PostsApiController {
  constructor(private readonly posts: PostsService) {}

  @Get(':id')
  find(@Param('id') id: string) {
    return this.posts.find(id)
  }
}
```

With Veneer, the controller loads the post one time. The page comes with the HTML of the post,
and the props are in the page for the app in the browser.

```ts
import { Controller, Get, Module, Param, Req, Res } from '@nestjs/common'
import type { Request, Response } from 'express'
import { createSidecarClient } from '@veneer-ts/ssr'
import { VeneerModule, VeneerService } from '@veneer-ts/nestjs'

const { render, renderIsland } = createSidecarClient({
  url: process.env.VENEER_URL,
  token: process.env.VENEER_TOKEN,
})

@Controller('posts')
export class PostsController {
  constructor(
    private readonly veneer: VeneerService,
    private readonly posts: PostsService,
  ) {}

  @Get(':id')
  async show(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    await this.veneer.render(req, res, { post: await this.posts.find(id) })
  }
}

@Module({
  imports: [
    VeneerModule.forRoot({ render, renderIsland, assets: { scripts: ['/assets/app.js'] } }),
  ],
  controllers: [PostsController],
  providers: [PostsService],
})
export class AppModule {}
```

The route of the Ember app reads the post with `this.veneer.take('post')`. See the `veneer`
service in the README of `@veneer-ts/ember`.

## Decorators

The package uses no decorator. A factory provider makes `VeneerService`. So the package needs no
decorator config.

Your app uses the decorators of Nest, as each Nest app does. Its `tsconfig.json` needs
`"experimentalDecorators": true` and `"emitDecoratorMetadata": true`. The Nest CLI writes these
two options for a new app. Without `emitDecoratorMetadata`, Nest cannot find a provider from
the type of a constructor parameter. Then write `@Inject(VeneerService)` on the parameter.

## The renderer

`render` and `renderIsland` come from one of two sources. See "Two ways to render" in the
README of `@veneer-ts/ssr`.

- A sidecar in a process of its own: `createSidecarClient()` of `@veneer-ts/ssr`. Start the
  sidecar with `npx veneer-sidecar dist/ssr/ssr.js`. Give the client the token of the sidecar
  (`token`), when the sidecar has one. See [Security](#security).
- The Ember app in the same process: `createEmberRenderer()` and `createIslandRenderer()` of
  `@veneer-ts/ssr/ember`.

## API

### `VeneerModule.forRoot(options)`

It gives a dynamic module that provides and exports `VeneerService`. The options are the
options of `createVeneerHost()` in the README of `@veneer-ts/ssr` ("The core of an adapter"),
and `isGlobal`:

| Option           | Default                | Description                                                                                  |
| ---------------- | ---------------------- | -------------------------------------------------------------------------------------------- |
| `render`         | (required)             | The `Render` of the Ember app.                                                               |
| `renderIsland`   | none                   | The `RenderIsland`. Without it, `island()` throws.                                           |
| `assets`         | none                   | `{ styles?, scripts?, head?, body? }`: the tags of the app in the document.                  |
| `lang`, `rootId` | none                   | The `lang` of `<html>` and the id of a `<div>` around the body.                              |
| `fallback`       | `true`                 | When the renderer is not available, send the page for the browser only. When `false`, throw. |
| `forwardHeaders` | `['accept-language']`  | The request headers that go to the renderer.                                                 |
| `logger`         | `new Logger('Veneer')` | Gets the warning of a fallback: an object with `warn(message)`.                              |
| `isGlobal`       | `false`                | Provide `VeneerService` to each module of the app, with no import.                           |

### `VeneerModule.forRootAsync({ imports?, inject?, useFactory, isGlobal? })`

It makes the options with a factory, for example from a config provider. `useFactory` gets the
providers of `inject`, in the same order, and gives the options or a promise of them.

```ts
VeneerModule.forRootAsync({
  imports: [AppConfigModule],
  inject: [AppConfig],
  useFactory: (config: AppConfig) => ({
    ...createSidecarClient({ url: config.veneerUrl, token: config.veneerToken }),
    assets: { scripts: ['/assets/app.js'] },
  }),
})
```

`VENEER_OPTIONS` is the injection token of the options.

### `veneer.render(req, res, props?, { status? })`

It renders the page of the request and sends it. Get `req` with `@Req()` and `res` with
`@Res()`. With `@Res()`, Nest does not send a response of its own.

- The app gets `req.originalUrl` (the path and the query), the forwarded headers and the props.
  `props` must be a JSON object.
- It sends the document with the status and the headers of the result.
- A redirect of the app gives the status and a `location` header, for example a 302.
- `status` replaces the status of the app, but not the status of a redirect. For example, send
  a form with errors with `{ status: 422 }`.
- The promise resolves after the response is sent.

### `veneer.island(req, name, props?)`

It gives the markup of one island for a page of the host: a view of `@Render()`, or the string
that a handler returns. The markup is HTML: write it with no escape.

```ts
@Get()
async home(@Req() req: Request) {
  const card = await this.veneer.island(req, 'PostCard', { post: await this.posts.latest() })
  return `<main>${card}</main>`
}
```

The browser makes the island live with `bootIslands()` of `@veneer-ts/ember`.

## The fallback

The renderer is "not available" when the sidecar does not run, does not answer in the time
limit, answers 5xx, or sends a body that is not JSON. Then Veneer does not fail the request:

- `render()` sends the page for the browser only: the same document with an empty body and the
  state script. The status is 200, or `status`. The app in the browser renders the page from
  the props.
- `island()` gives the markup with an empty body. `bootIslands()` renders it in the browser.
- The Nest `Logger` gets one warning for each fallback, with the context `Veneer`. The `logger`
  option replaces it. For example:

```text
veneer: the renderer is not available (the sidecar answered 500: the render failed). The page /posts/1 renders in the browser only.
```

With `fallback: false`, the error goes to the exception filters of Nest.

An Ember renderer in the same process is never "not available". An error of the app (for
example in a route template) goes to the exception filters.

## Errors

A rejected promise of `render()` or `island()` goes to the exception filters of Nest. These
errors get there:

- `RenderRefusedError`: the sidecar answered 4xx, for example 404 for an island name that the
  renderer does not have. The status of the sidecar is in `error.sidecarStatus`. A 401 tells
  that the client has no token, or that its token is incorrect.
- `UnsafeRedirectError`: the app sent a redirect to a location that is not a path on this site.
- `TypeError`: the props are not a JSON object, or the name of an island is bad.
- An error of the Ember app in the same process.

None of these errors is an `HttpException`. So the base exception filter of Nest answers 500
(`@nestjs/core/exceptions/base-exception-filter.js`, `handleUnknownError`).

## Security

- The props go into the page as JSON. The browser can read each prop. Do not put a secret in
  the props.
- Only the headers of `forwardHeaders` go to the renderer. Do not forward `cookie` or
  `authorization`: load the data in the controller, and send it as props.
- A redirect of the app must go to a path on this site. A different host throws an
  `UnsafeRedirectError`.
- `assets.head` and `assets.body` go into the page as they are. They must come from a source
  that you trust.
- The sidecar renders for each client that has its token. Start it with a token
  (`--token-file <path>` or `VENEER_SIDECAR_TOKEN`), and give the same token to the client
  (`createSidecarClient({ token })`). Let it listen on a private address. On a host that is not
  a loopback address, the sidecar does not start with no token, unless you give
  `--allow-no-token`. See "The token" in the README of `@veneer-ts/ssr`.
- The server functions are a middleware of the Express app. It runs before the middleware of
  `main.ts` (`app.use`, sessions, passport, `enableCors`) and outside the pipeline of Nest. A
  guard (also an `APP_GUARD`), an interceptor or an exception filter does not apply to a call.
  The Origin check and the `Veneer-Function` header stop a page of a different site. They do
  not authenticate a user. Do the authorization in `context` or in the function. In `context`,
  a value that a later middleware sets, such as `req.user`, is `undefined`.

## Tests

`packages/nestjs/tests/nestjs.test.ts` starts a Nest app on the Express platform on port 0, and
sends the requests with `fetch`. The tests call each Nest decorator as a function, so they need
no decorator config. The shared suite of `packages/ssr/tests/host/suite.ts` runs on it with an
Ember renderer in the same process, with the sidecar client and `createSidecar()` in the same
process, and with the `veneer-sidecar` CLI and the blog app of the tests. The CLI tests need
`pnpm build` first. More tests check the `Veneer` context of the logger, `forRootAsync()`,
`isGlobal`, and a HEAD request.

The tests use `@nestjs/common`, `@nestjs/core` and `@nestjs/platform-express` 11.2.12. The
Fastify platform of Nest is not tested, and the base exception filter is not tested: the tests
use an exception filter of their own.

## License

MIT. See [LICENSE](https://github.com/ember-workbench/veneer/blob/main/LICENSE).
