# @veneer-ts/ember

The Veneer parts of an Ember app, on the server and in the browser:

- The `veneer` service: the props that the host (Rails, Django or Node) loaded for the page.
  With no Veneer host, the props are empty and the app fetches its data, as a stock Ember app
  does.
- [`<Head>`](#head): the title, the meta tags and the link tags of the document.
- [`bootIslands()`](#islands): boots the islands of a Rails or Django page.
- [`visitWithRehydration()`](#rehydration): boots the app and keeps the server DOM.

> Veneer is not released. Do not use this package in production yet.

```bash
pnpm add @veneer-ts/ember
```

The addon puts the service at `service:veneer`.

```ts
import Route from '@ember/routing/route'
import { service } from '@ember/service'
import type { VeneerService } from '@veneer-ts/ember'

export default class PostRoute extends Route {
  @service declare veneer: VeneerService
  @service declare store: StoreService

  model({ id }: { id: string }) {
    // The props of the host on the first visit. A later visit fetches.
    return this.veneer.take<Post>('post') ?? this.store.findRecord('post', id)
  }
}
```

- `props`: all the props of the page. `{}` with no Veneer host.
- `take(key)`: the prop `key`, one time only. Each later call gives undefined.
- `isServer`: true in a server render.
- `headers`: the request headers of a server render. `{}` in the browser.
- `setStatus(code)`: sets the status of a server render, such as 404. No effect in the browser.
- `readState(document)`: reads the state script (`#veneer-state`) that the host put in the page.
- `refresh()`: in the browser, loads the props of the page again. See
  [The refresh of the props](#the-refresh-of-the-props).
- `props` is tracked: a template that reads `veneer.props` updates after a refresh.

## Head

```gjs
import { Head } from '@veneer-ts/ember'

<template>
  <Head
    @title={{@model.title}}
    @meta={{array (hash name="description" content=@model.summary)
                  (hash property="og:title" content=@model.title)}}
    @link={{array (hash rel="alternate" href="/feed.xml")}}
    @canonical={{@model.url}}
  />
</template>
```

- `@title`: the `<title>`.
- `@meta`: the `<meta>` tags. Each has a `name` or a `property`, and a `content`.
- `@link`: the `<link>` tags, with `rel` and `href`.
- `@canonical`: the URL of `<link rel="canonical">`.

Rules:

- A later or deeper `<Head>` wins for the title, the canonical link and each meta `name` or
  `property`. Thus the application template can set the defaults, and a route can replace them.
  Each other link is a tag of its own.
- When a `<Head>` is destroyed (for example, after a transition), its tags go, and the tags of
  the other `<Head>`s come back.
- On the server, `<Head>` writes into the SimpleDOM `document.head` of the render, so
  `RenderResult.head` has the tags. In the browser, it writes into `document.head`.
- Each tag has the `data-veneer-head` attribute. In the browser, `<Head>` takes over the tags of
  the server render, so the page has no copy. Its `<title>` goes before a static `<title>` of
  the page, because the browser shows the first one.
- `<Head>` has no template: it renders an empty comment, and the app needs no template
  compiler for it. It uses a component manager (`setComponentManager`, RFC 213).
- In a development build, a meta with no `name` and no `property` stops the render with an
  assertion. A production build skips the tag.
- A classic app (loose mode) finds it at `component:head`.

Without Veneer, an app sets `document.title` in the browser only, and the server HTML has no
title and no meta tags. With Veneer, the same `<Head>` gives the tags to the server HTML and to
the browser.

## Islands

An island is one Ember component in a page that Rails (`veneer_island`) or Django
(`{% veneer_island %}`) renders, with the server HTML of the component and its props. The
markup is in the README of `@veneer-ts/ssr`.

```ts
// The entry of the browser bundle.
import { bootIslands } from '@veneer-ts/ember'
import PostCard from './components/post-card'

const islands = bootIslands({ islands: { PostCard } })
// Later, to remove them: islands.destroy()
```

- For each `[data-veneer-island]` under `root` (the default is `document`), `bootIslands`
  reads the props script, finds the component by the island name, and renders it into the
  `[data-veneer-root]` element with `renderComponent`, with the props as args.
- It reads each island before it renders one. An unknown name, or props that are not a JSON
  object, stop the boot with an error that names the island. The page then keeps its server
  HTML.
- `owner`: give an app instance (or another owner) when a component uses services. Without it,
  the islands share a new empty owner.
- The client render replaces the server HTML of each island: no rehydration for islands.
  `renderComponent` always uses the client builder of Glimmer.
- `destroy()` destroys each component and removes what it rendered.

Without Veneer, a Rails or Django page with Ember widgets has an empty element for each widget
until the bundle loads. With Veneer, the page has the server HTML of each widget, and the
browser makes it live.

### The names in Ember Inspector

Ember Inspector shows the debug render tree. In this tree, each island root has its island
name: `PostCard` for `bootIslands({ islands: { PostCard } })`. The components in an island keep
the names that their templates give.

Without the shim, `renderComponent` gives each root the name `{ROOT}`, also for a class
component. All the islands of a `bootIslands` call share one renderer. Thus, when `PostCard` is
an island, a `<PostCard />` in a different island also has the name `{ROOT}`.

- When two island names have the same component, the first name in the page wins. Glimmer keeps
  one name for each component in a renderer.
- The shim uses private APIs of ember-source. While `bootIslands` renders, it changes the debug
  name `{ROOT}` that `renderInvocation` of `@glimmer/runtime` gives to `ConstantsImpl.component`
  of `@glimmer/program`. After the render, it puts back the method, also after an error.
  `src/island-names.ts` has the files and the lines in ember-source 7.4.2.
- The shim supports ember-source 7.4.x only. On a different version, it does nothing, and the
  roots have the name `{ROOT}`. Then `tests/islands.test.ts` fails: test the shim again before
  you change the version, then change the pin.
- We know of no RFC or PR that changes the root name. The main branch of ember.js (4c31bb5e,
  2026-12-05) still has `{ROOT}`.
- The app bundle must resolve `@glimmer/program` to ember-source. Embroider does this: it is in
  the `renamed-modules` of ember-source.

## Rehydration

Render with `createEmberRenderer({ app, rehydrate: true })` on the server. Then boot the app in
the browser with `visitWithRehydration`:

```ts
// The entry of the browser bundle. Make the app with `autoboot: false`.
import { readState, visitWithRehydration } from '@veneer-ts/ember'
import Application from './app'

const app = Application.create({ autoboot: false })
await visitWithRehydration(app, readState(document)?.url ?? location.pathname)
```

- `visitWithRehydration(app, url, options?)` calls `app.visit(url, { ...options,
_renderMode: 'rehydrate' })`. Glimmer takes over each node of the server DOM, and does not
  render it again.
- `url` is the URL of the app, as `app.visit()` takes it. The state script of the page has the
  URL that the server rendered.
- `options.rootElement` is the element that has the server DOM. The default is
  `document.body`, as the layouts of the Rails gem and the Django package give. The state script
  after the app stays.
- With no markers in the root (for example, the host fell back to an empty body), the app
  renders as usual.
- `canRehydrate(root)` tells if the root has the markers and the version of Ember is one that
  the shim supports.

Without Veneer, the browser app renders the page again and replaces the server HTML. With
Veneer, each node of the server stays the same node, and the app is live on it.

### The pin of the rehydration shim

The shim uses private APIs of ember-source: the `_renderMode` boot option
(`@ember/application/instance.js`, the `BootOptions` class), `service:-dom-builder`, which
gives the `serializeBuilder` or the `rehydrationBuilder` of Glimmer, and the comment `%+b:0%`
(`SERIALIZATION_FIRST_NODE_STRING` of `@glimmer/runtime`). FastBoot used the same machinery, but
no RFC makes it public. A different version of Ember can change it with no notice.

Thus the shim supports ember-source 7.4.x only (`REHYDRATION_EMBER_VERSIONS`):

- `tests/rehydrate.test.ts` reads the version of ember-source and fails on a different version.
  Test the shim again before you change the version, then change the pin.
- On a different version, `visitWithRehydration` removes the server DOM, logs a warning, and
  the app renders again. Thus the page does not show the app two times.
- `tests/browser/rehydrate.test.mjs` proves it in Chromium: Node renders the app, Vite bundles
  the same app, and the test checks that a node of the server is the same node after the boot,
  and that a click updates tracked state. Run it after the build of `@veneer-ts/ssr` and
  `@veneer-ts/ember`, with Playwright and Chromium on the machine:

  ```bash
  node --test packages/ember/tests/browser/rehydrate.test.mjs
  ```

## Server functions

`veneer functions` (in `@veneer-ts/codemod`) reads the manifest of the server functions of the
host, and writes a typed module for the app. Each export is an async function. It sends the
args with the keys in camel case, and gives the value with the keys in camel case:

```ts
import { createComment } from 'my-app/server-functions'

const comment = await createComment({ postId: 1, body: 'Hi' })
```

- The function sends `POST /_veneer/fn/<name>` with `Content-Type: application/json`,
  `Veneer-Function: 1`, and `X-CSRF-Token` when the state script of the page has a `csrf` token
  (Rails, Django, Laravel).
- It throws a `ServerFunctionError` when the host refuses the call or the call fails. The error
  has `kind` (`invalid`, `forbidden`, `not-found` or `failed`), `status` (0 when the server did
  not answer), `message` and `fields`: for a 422, the messages of each field, with the path in
  camel case (`author.userId`, `tags.0`).
- A host can serve the functions at a different path. Then call
  `setServerFunctionPrefix('/api/fn/')` one time, before the first call.

In a template, `serverAction` gives the state of the calls of one function:

```gjs
import { on } from '@ember/modifier'
import { fn, hash } from '@ember/helper'
import { serverAction } from '@veneer-ts/ember'
import { createComment } from 'my-app/server-functions'

<template>
  {{#let (serverAction createComment) as |post|}}
    <button disabled={{post.isPending}}
      {{on "click" (fn post.run (hash postId=@post.id body=@body))}}>Post comment</button>
    {{#if post.error}}<p>{{post.error.message}}</p><p>{{post.error.fields.body}}</p>{{/if}}
  {{/let}}
</template>
```

- `run(args)` calls the function. Its promise gives the value, or undefined after an error. It
  does not reject, so a click handler has no unhandled rejection.
- `isPending`, `error`, `value` and `refresh` are tracked. `error` is the error of the last
  call, and a new call clears it. `value` is the last value: an error does not clear it.
  `refresh` is true when the host asked the page to load its data again after the last call. An
  error clears it.
- Two calls can run at the same time. The state shows the last call that started: an earlier
  answer that comes later does not change it.
- `tests/browser/server-functions.test.mjs` proves it in Chromium against a Node host.

### Forms with no JavaScript: `<ServerForm>`

`<ServerForm>` is a form that posts to a server function. It works with no JavaScript, and
with JavaScript the page does not load again:

```gjs
import { ServerForm } from '@veneer-ts/ember/server-form'
import { createComment } from 'my-app/server-functions'

<template>
  <ServerForm @fn={{createComment}} as |form|>
    <input type="hidden" name="post-id" value={{@post.id}}>
    <textarea name="body">{{form.values.body}}</textarea>
    {{#if form.error}}<p>{{form.error.fields.body}}</p>{{/if}}
    <button type="submit" disabled={{form.isPending}}>Post comment</button>
  </ServerForm>
</template>
```

- It renders `<form method="post" action="/_veneer/fn/<name>" ...attributes>`, the hidden field
  `_veneer_return` (the URL of the page) and the CSRF field of the host when it has one (Rails
  `authenticity_token`, Django `csrfmiddlewaretoken`, Laravel `_token`). The server render
  writes them, so the form works before the app boots.
- The name of a field is the key of the args in kebab case (`post-id`), with a dot for a nested
  object (`author.name`). A repeated field gives a list. The host converts the text of a field to
  the type of the args schema.
- With no JavaScript, the browser posts the form. The host answers 303 to the page. After a 422
  or a 500, the host keeps the error and the text of the fields in the `veneer-form` cookie
  (`__Host-veneer-form` on HTTPS), and the next render shows them: `form.error` and
  `form.values`. The cookie does not keep the text of a password field, so `form.values` has no
  password.
- With JavaScript, a submit posts the same body with `fetch`, with `Veneer-Function: 1` and
  `X-CSRF-Token` when the page has a token. The block shows `isPending`, then `value` or
  `error`. A success loads the props of the page again (see below), as the page after a post with
  no JavaScript does.
- `form.error` is a `ServerFunctionError` after both posts: its `fields` have the paths in camel
  case (`postId`). `form.values` is `{}` after a post with JavaScript: the fields keep their text.
- The `veneer` service gives the parts of the state that the component reads: `url`, `csrf`
  (`{ field, token }`) and `form`. On the server they come from the render request, in the
  browser from the state script.
- The component uses `template()` of `@ember/template-compiler`
  ([RFC 931](https://github.com/emberjs/rfcs/blob/main/text/0931-template-compiler-api.md)). A
  build that compiles `template()` in the code of an addon compiles it ahead of time. Without
  that, ember-source (6.8 and 7.4) compiles the template in the browser: the bundle then has the
  template compiler, and the compile uses `new Function`, which a Content Security Policy with no
  `unsafe-eval` refuses. So `<ServerForm>` has its own entry, `@veneer-ts/ember/server-form`: an
  app that does not use it does not load it. The app tree of the addon also has it at
  `component:server-form`, for the classic resolver.
- On a page with `Referrer-Policy: no-referrer`, a browser sends `Origin: null` with a form post,
  and a host that checks the Origin refuses it.
- `tests/browser/server-functions.test.mjs` posts a form in Chromium against a Node host, with
  JavaScript and with JavaScript off.

### The refresh of the props

A server function can ask the page to load its data again (`refresh()` in the function on the
host). Then the call refreshes the page before its promise resolves, so `serverAction` stays
pending until the page has the new data:

1. `refresh()` of the `veneer` service sends `GET` for the full URL of the page with no hash
   (`location.href`) with `Accept: application/vnd.veneer.props+json` (`PROPS_MEDIA_TYPE`),
   `credentials: 'same-origin'` and `mode: 'same-origin'`. A relative URL is not safe: a path
   that starts with `//` is a URL of a different host.
2. The host runs the page action and answers the state of the page as JSON, with no render.
   The service reads it with the checks of `readState`.
3. The service replaces the props and the CSRF token. The next call sends the new token.
4. It clears the taken props, and calls `refresh()` of the router service
   ([RouterService#refresh](https://api.emberjs.com/ember/release/classes/RouterService/methods/refresh?anchor=refresh)).
   Each model hook runs again, and `take()` gives the new props.

- The service links itself to the client when Ember makes it in the browser, and removes the
  link when it is destroyed. The instance initializer of the addon
  (`app/instance-initializers/veneer.js`) makes the service at boot, so each app has the link. A
  server render never makes the link.
- With no `veneer` service in the browser (an island page, or a page with no Ember app), the
  call reloads the page: this is the only refresh that gives the page the new data.
- A failed refresh does not lose the value of the call: the promise gives the value, and the
  error goes to `console.error` with the message `veneer: the refresh of the page failed.` When
  the props answer fails (no answer, a 5xx status, or a body that is not a state),
  the page keeps its props. A direct call of `veneer.refresh()` rejects with the error.
- When the answer comes after a redirect (`response.redirected`), or from a different origin,
  it is the state of a different page. The service then reloads the page (`location.reload()`)
  and does not change the props.
- When two refreshes run at the same time, the last one that started wins.

## License

MIT. See [LICENSE](https://github.com/ember-workbench/veneer/blob/main/LICENSE).
