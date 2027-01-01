# Veneer

Veneer is a downstream distribution of Ember. It adds server rendering, islands, rehydration,
array and object literals and template strings in templates, typed query params, a typed router
and context providers to stock Ember, without a fork. The plan
and each decision are in the one-pager `docs/one-pagers/2026-12-05-veneer/index.html`. Work
proceeds one release step at a time, test first. Do not reopen a decision that the one-pager
records without a question to Joe. If a spike shows that a decision is wrong, say so, and record
the change in the one-pager (see "Plans and decisions").

## Skillsaw

When working in this repository, use the Skillsaw skills that apply to your task.
Follow the [Skillsaw setup](CONTRIBUTING.md#skillsaw-setup) in a fresh checkout.

<!-- prettier-ignore-start -->

<!-- skillsaw:start -->
## skillsaw skills

This repo uses the skillsaw skills. Each skill is a folder with a `SKILL.md` file.

- Skills: `.agents/skills/<name>/SKILL.md`. Read the file of a skill before you do its task.
- Rules: `.agents/rules/*.md`. Obey each rule in all work.
- Procedures: `.agents/procedures/*.md`. Read one only when a skill names it.
- Each skill starts with an interview. Ask only the questions that the repo does not answer.
- After an install, do the `.agents/skills/configure/SKILL.md` skill one time: it sets the
  livery, the folders and the issue tracker of the repo.
<!-- skillsaw:end -->

<!-- prettier-ignore-end -->

## The gate

Use Node 24. The default Node 22 of some machines stops ESLint with `ERR_REQUIRE_CYCLE_MODULE`.

```bash
volta run --node 24.11.1 pnpm install
volta run --node 24.11.1 pnpm gate
```

`pnpm gate` runs each check that CI runs, in the same order: format, build, lint (ESLint, RuboCop
and golangci-lint), typecheck, unit tests, the browser tests (rehydration and lazy engines in
Chromium, with Playwright), the runtime tests of Hono and Next.js (`pnpm test:edge`: Node, Bun,
Deno, workerd and the Vercel Edge VM), the tests of the Ruby gems, the Python packages and the
Laravel package (Ruby 3.2 or later with Bundler, Python 3.10 or later, and PHP 8.2 or later with
Composer must be on the machine; the Go package needs Go and golangci-lint 2.14.0), each host
adapter against the real render sidecar (`pnpm test:hosts:e2e`), the docs check (skillsaw) and the
site (`pnpm site:gate`, as `pages.yml` builds it). Playwright is a pinned dev dependency: CI
installs its Chromium before the gate. Do not install another Playwright version.
CI runs `pnpm gate` and nothing else. `pnpm gate --from <step>` starts at a later step.

## The packages

- `@veneer-ts/ssr`: the render contract (`RenderRequest`, `RenderResult`, `Render`), the island
  contract (`islandMarkup`, `IslandRequest`), `parseRenderRequest` and `parseIslandRequest` (the
  trust boundaries for each request that a host sends), the Ember renderers for Node
  (`createEmberRenderer` and `createIslandRenderer` in `@veneer-ts/ssr/ember`), the render
  sidecar and its CLI (`veneer-sidecar`), and the Node hooks that resolve the bare Ember names
  (`@veneer-ts/ssr/register`). The server function contract is in `functions.ts`:
  `parseFunctionCall` and `parseFunctionBody` (the trust boundaries of a call), the manifest
  (`parseManifest`, `manifestJson`), the schema check (`checkFunctionArgs`, `shapeResult`) and
  the names (kebab case on the wire). Each host adapter runs the cases of
  `tests/fixtures/function-calls.json`, `function-manifest.json` and `function-names.json`.
- `@veneer-ts/ember`: a v2 addon. `VeneerService` gives a route the props of the host, on the
  server and in the browser. `bootIslands`, `<Head>` and `visitWithRehydration`. A shim on
  ember-source 7.4.x gives each island root its name in Ember Inspector (`island-names.ts`).
- `@veneer-ts/compiler`: array and object literals and template strings in templates, in the
  JS forms and in the forms of the upstream Handlebars parser (`[a b]`, `(k=v)`, `{{k=v}}`), and
  `this.#private` in a class template. `rewriteLiterals`, `transformModule`, the Vite plugin
  (`@veneer-ts/compiler/vite`) and the `veneer-literals` CLI. `tests/upstream.test.ts` uses the
  Handlebars parser of ember-source as the reference for the upstream forms.
- `@veneer-ts/query-params`: codecs, `defineQueryParams`, `routeQueryParams` and
  `queryParamsFor`. Its README has the list of Ember query param quirks, each with a test.
- `@veneer-ts/router`: the typed router. `parseRouter` reads `Router.map`, the `veneer-routes`
  CLI writes the route types, and `typedRouter` checks each call against them.
- `@veneer-ts/shims`: a v2 addon of shims on private Ember APIs, each pinned to the Ember
  versions in its peer range. `withArgs` passes an object as the named args of a component.
- `@veneer-ts/engines`: a v2 addon, the runtime of lazy v2 engines, from ember-engines pull
  request 924. `Engine`, `<LinkToExternal>` and `EngineRouterService`, and `setupEngine` and
  `loadEngine` in `@veneer-ts/engines/test-support`. It uses private APIs of Ember, pinned as in
  `@veneer-ts/shims`. `tests/apps/` has the host app (compat and Vite) of its browser test.
- `@veneer-ts/codemod`: the `veneer` CLI. `veneer adopt` moves an app to Veneer and writes a
  test for each file that it changes. `veneer eject` moves the app back.
- `@veneer-ts/test-support`: builders for tests, such as `renderRequest()`, and
  `renderToString`, `renderLive` and `ssrTestApp` in `@veneer-ts/test-support/ember`.

Each package is plain TypeScript. `tsc --build` writes the declarations and `tsup` writes the
JavaScript. `pnpm build` builds one package at a time: `tsc --build --force` in a package also
writes the declarations of each package that it references, so a parallel build can read a
half-written `.d.ts` file of `@veneer-ts/ssr`. Each package is a reference of the root `tsconfig.json`. The unit tests are
`packages/<name>/tests/**/*.test.ts`. Vitest runs them from the root (`pnpm test`).
`@veneer-ts/<name>` resolves to `packages/<name>/src/index.ts` in a test.

The other parts are not in `packages/`:

- `ember-source/`: the patches to `ember-source` and the build that applies them
  (`build.mjs`, `plan.mjs`, tests in `lib.test.mjs`). `.github/workflows/ember-source.yml` runs
  it each week. The full build installs and builds ember.js, which takes some minutes.
  `--apply-only` checks only that each patch applies.
- `ruby/veneer-core/`: the Ruby core gem `veneer-core` (`require "veneer"`), and `Veneer::Rack`
  for a plain Rack app, Sinatra, Roda or Hanami.
- `ruby/veneer-rails/`: the Rails gem, on the core gem. `pnpm test:ruby` tests both gems.
- `python/veneer-core/`: the Python core package `veneer-core` (`import veneer`), with the pages
  for a plain WSGI or ASGI app.
- `python/veneer-django/` and `python/veneer-fastapi/`: the Django and FastAPI packages, on the
  core package. `pnpm test:python` tests the three packages, each in its own virtualenv.
- `php/veneer-laravel/`: the Laravel package `joegaudet/veneer-laravel` (`pnpm test:laravel`).

The gem and the PyPI package of the core are `veneer-core`, because the name `veneer` is not free
on RubyGems.org and on PyPI. The code still loads as `veneer`.

Each host adapter writes the same bytes for the state script, the island markup and the HTML
document of a page. The fixtures of `@veneer-ts/ssr` are the reference:
`packages/ssr/tests/fixtures/page-html.json`, and the cases of `islandMarkup` and `stateScript`.
The Node adapters (`packages/express`, `fastify`, `hono`, `nestjs`, `next`) use `pageHtml` of
`@veneer-ts/ssr`. They render in the process (`createEmberRenderer`) or send the request to a
sidecar (`createSidecarClient`).

## Rules

- Write the test first, and see it fail. Then write the code.
- No suppression: no `@ts-ignore`, no `eslint-disable`, no skipped tests, no wider types.
- Each patch to Ember names the upstream RFC or PR that makes it unnecessary. Use the highest
  layer that can make a change: a plugin on stock Ember, then a shim pinned to a version, then a
  patch to `ember-source`.
- Do not write an Ember API from memory. Read the Ember source or the API docs, and put the URL
  next to the code.
- A shim or a renderer that uses a private Ember API names the file in ember-source and the
  versions that it supports, and a test fails on another version.
- The sidecar needs a token (`VENEER_SIDECAR_TOKEN` or `--token-file`, never an argument) on an
  address that is not loopback. A client sends it as a Bearer token and never puts it in a log
  line, an error message or an inspect output. A 401 is an error of the host: no fallback.
- The root entry of `@veneer-ts/ssr` imports only Node built-ins. The contract is JSON, so a Ruby
  or Python host can send it. Only the Ember renderer (`@veneer-ts/ssr/ember`) needs SimpleDOM.
- `@veneer-ts/ssr/fetch` imports no Node built-in, so Hono and Next.js can use it on Workers and
  on the Edge runtime. `@veneer-ts/hono` and `@veneer-ts/next` import only this entry.
  `packages/ssr/tests/fetch-entry.test.ts` bundles them and fails on a Node built-in.
- A relative import in `packages/*/src` ends in `.js` (`from './host.js'`), so the types load
  in an app with `"moduleResolution": "nodenext"`. `scripts/types.test.mjs` checks the build.
- The tests render real Ember apps in Node. `vitest.config.ts` and the Node hooks resolve the
  bare Ember names (`@ember/*`) to `ember-source` with one table: `packages/ssr/src/ember-names.ts`.
- Commit on each gate pass. Stage explicit paths. Do not merge, tag or publish: Joe runs the
  release command.
- Write all prose in ASD-STE100 Simplified Technical English.

## Shared files

`scripts/release-kit/` and `scripts/workbench-footer/` are copies of the Ember Workbench kits.
Do not edit them. To update a kit, run `node scripts/release-kit/release-kit.mjs --from <url>` or
`node scripts/workbench-footer/footer.mjs --from <url>`, with the folder of the kit in Ember
Workbench or its raw URL. The header and the footer of each page of `docs/site/` come from
`workbench-footer.json`: run `node scripts/workbench-footer/footer.mjs` after a change to that
file. Add each new page to its `pages`. The kit also writes `workbench-footer.css`,
`workbench-landing.css` and `workbench-guide.css` in `docs/site/`.

## Plans and decisions

The one-pager is a skillsaw page: one HTML file, and the HTML is the source. `docs/index.html` is
the knowledge base. Do not write a new plan in Markdown.

- After you edit a page: `pnpm exec skillsaw one-pager build <file>`, then
  `pnpm exec skillsaw tree build`. Do not edit `docs/one-pagers/index.html` or `docs/index.html`:
  the CLI writes them.
- `docs/tree.json` places the pages in the knowledge base. Its `up` link goes to the Ember
  Workbench knowledge base.

## The site

`docs/site/` is the marketing page at https://ember-workbench.dev/veneer/. It follows the Ember
Workbench brand rules: https://ember-workbench.dev/BRAND.md. Read them before a change to the
site. `pnpm site:build` copies the knowledge base into `docs/site/docs/`. After a change to the
headline, render the share image again:
`node scripts/workbench-footer/card.mjs docs/site/index.html docs/site/social-card.png`.

The search controls of the header and the footer open the command palette of the Workbench on
ember-workbench.dev. On another host, `docs/site/site.js` opens the Scribe palette. The bundle is a copy in
`docs/site/vendor/scribe-palette/` (`scripts/scribe-palette/README.md` tells how to update it).
`pages.yml` writes the search index with `node scripts/scribe-palette/index.mjs`. Run it before
a local preview, or the search finds nothing.
