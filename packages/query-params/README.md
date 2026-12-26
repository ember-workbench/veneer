# @veneer-ts/query-params

Typed query params for [Veneer](https://ember-workbench.dev/veneer/) and stock Ember 6.8 or later. A
definition gives a codec and a default for each param. The package reads the URL into typed
values, keeps the default values out of the URL, and changes the URL through the public router
service. It does not patch Ember.

> Veneer is not released. Do not use this package in production yet.

```bash
pnpm add @veneer-ts/query-params
```

## Without the package, and with the package

Without the package, the controller declares each param. Ember takes the type of each value from
its default value on the controller:

```ts
// app/controllers/search.ts
export default class SearchController extends Controller {
  queryParams = ['page', 'sort', 'tags']
  page = 1
  sort = 'new'
  tags: string[] = []
}

// app/routes/search.ts
export default class SearchRoute extends Route {
  queryParams = { page: { refreshModel: true } }

  model(params: { page: number; sort: string; tags: string[] }) {
    // ?page=abc gives NaN. ?sort=bogus gives "bogus". ?tags=a,b throws a SyntaxError.
    // The URL has the tags as JSON: ?tags=%5B%22a%22%5D
  }
}
```

With the package, one definition gives the types, the defaults and the declaration. The app has
no controller:

```ts
// app/query-params/search.ts
import {
  defineQueryParams,
  integer,
  list,
  oneOf,
  string,
  type QueryParamValues,
} from '@veneer-ts/query-params'

export const searchParams = defineQueryParams({
  q: string,
  page: integer.default(1),
  sort: oneOf(['new', 'old']).default('new'),
  tags: list(string).default([]),
})
export type Search = QueryParamValues<typeof searchParams>
// { q: string | undefined; page: number; sort: 'new' | 'old'; tags: string[] }

// app/routes/search.ts
import { routeQueryParams } from '@veneer-ts/query-params'

export default class SearchRoute extends Route {
  queryParams = routeQueryParams(searchParams, { refreshModel: true })

  model(params: Record<string, unknown>) {
    const { q, page, sort, tags } = searchParams.parse(params)
    // ?page=abc gives 1. ?sort=bogus gives 'new'. ?tags=a,b gives ['a', 'b'].
  }
}

// app/components/search-pager.gts
import { queryParamsFor } from '@veneer-ts/query-params'

export default class SearchPager extends Component {
  @service declare router: RouterService

  get search() {
    return queryParamsFor(this.router, searchParams)
  }

  next = () => this.search.update({ page: this.search.values.page + 1 })

  <template>
    Page {{this.search.values.page}}
    <button type="button" {{on "click" this.next}}>Next</button>
  </template>
}
```

## Codecs

A codec reads one raw value of the URL (`parse`) and writes it back (`serialize`). `parse` gives
`undefined` for a bad value: the param then uses its default. `codec.default(value)` gives a
param with a default, of type `T`. A codec with no default gives `T | undefined`.

| Codec          | Value              | Reads                                                | Writes           |
| -------------- | ------------------ | ---------------------------------------------------- | ---------------- |
| `string`       | `string`           | each string, `""` too                                | the string       |
| `number`       | `number`           | a finite decimal: `12`, `-1.5`, `1e3`                | `String(value)`  |
| `integer`      | `number`           | a safe integer in decimal digits: `2`, `-7`          | `String(value)`  |
| `boolean`      | `boolean`          | `true`, `1`, `false`, `0`                            | `true`, `false`  |
| `date`         | `Date` (00:00 UTC) | `yyyy-mm-dd`, a real day only                        | `yyyy-mm-dd`     |
| `oneOf([...])` | one of the strings | one of the strings                                   | the string       |
| `list(codec)`  | `T[]`              | `a,b` (and `a[]=a&a[]=b`); one bad item makes it bad | `a,b`            |
| `json(guard)`  | `T`                | JSON that `guard` accepts                            | `JSON.stringify` |
| `createCodec`  | your type          | your `parse`                                         | your `serialize` |

- `number` rejects text that is not a finite decimal, such as `12abc`, `NaN` and `1e999`. It
  also rejects text that `Number()` accepts: `""`, `" 12"`, `0x10` and `Infinity`.
- `boolean` writes `true` and `false`. It also reads `1` and `0`. The Ember URL parser gives
  `"true"` for a key with no value, so `?open` is true.
- `date` uses UTC. `new Date('2026-12-05')` and `<input type="date">.valueAsDate` give the same
  value. Read the value with the UTC getters, such as `getUTCDate()`. The tests write and read
  each date in time zones from UTC-11 to UTC+14 and get the same day. A `Date` at local midnight
  east of UTC is the day before in UTC: do not make the value with `new Date(2026, 11, 5)`.
- `list` puts the items in one param with a comma between them. It escapes a comma in an item
  as `%2C` and a percent sign as `%25`. The empty string is the empty list. Stock Ember writes an
  array as JSON (see quirk 3). The package does not use JSON, because a person can read and write
  `?tags=a,b`, and because Ember gives the value of a param with no default to the package as a
  string. The package also reads `?tags[]=a&tags[]=b`: for this form the Ember URL parser gives
  an array of strings.
- `serialize` of a built-in codec throws a `RangeError` for a value that `parse` cannot read
  back: `NaN`, `Infinity`, `1.5` for `integer`, an invalid `Date`, or `['']` for `list(string)`
  (its text is the empty list). This is an error in the app, not in the URL.

## The definition

`defineQueryParams({ key: param, ... })` gives a definition. Each key is the name in the URL.

- `parse(raw)` reads the raw values: the `params` of a model hook,
  `transition.to.queryParams`, or `router.currentRoute.queryParams`. When the URL has no value
  or a bad value for a key, the value is the default. `parse` ignores the other keys. It does
  not throw, also when a custom codec throws.
- `serialize(values)` writes the values as strings. It omits each value that is `undefined` or
  equal to its default. It compares lists, dates and JSON values by their contents.
- `toRouter(values)` gives the `queryParams` for `router.transitionTo`, `replaceWith` and
  `urlFor`. It has each key: a string, or `undefined` for a default. For `undefined`, Ember
  removes the key from the URL and does not bring back the last value (see quirk 5).
- `keys`: the keys, in the order of the definition.
- `QueryParamValues<typeof definition>`: the type of the values.

## On the route: `routeQueryParams`

`routeQueryParams(definition, { refreshModel?, replace? })` gives the `queryParams` declaration
of the route, with the options for each key. Ember keeps a query param in the URL only when a
route or a controller declares it (see quirk 1). The declaration on the route is enough. The
declaration has no default value, so Ember does not convert the value: the model hook gets the
strings of the URL, and `definition.parse(params)` reads them.

Do not give a controller of the route a property with the name of a key. Ember then uses the
property as the default and converts the value of the URL to its type (see quirk 2).

## In the app: `queryParamsFor`

`queryParamsFor(router, definition)` takes the router service and gives:

- `values`: the typed values of the current URL. It is a getter: each read parses
  `router.currentRoute.queryParams` again. A template that reads it renders again after each
  transition. In a model hook, parse the `params` of the hook: `currentRoute` changes only at
  the end of the transition.
- `update(values, { replace? })`: changes some values and transitions to the new URL, on the
  current route. A default value goes out of the URL. A bad value in the URL goes out too. With
  `replace: true`, the router replaces the history entry (`router.replaceWith`). It gives the
  transition.

To go to the route from a different route, use `toRouter`:

```ts
this.router.transitionTo('search', { queryParams: searchParams.toRouter({ sort: 'old' }) })
const href = this.router.urlFor('search', { queryParams: searchParams.toRouter({ page: 2 }) })
```

## Why this design

- No service. The package uses the public router service: `currentRoute.queryParams`,
  `transitionTo`, `replaceWith` and `urlFor`. A service in the app tree needs the v1 shim
  (`@embroider/addon-shim`) and a registration. A function that takes the router service needs
  neither.
- No Ember import at run time. The package imports only the Ember types, so the build has no
  `import` statement, and a bundler does not have to find the Ember names in it.
- No controller. A declaration on the route keeps the param in the URL. With no controller,
  Ember makes one ([route.ts](https://github.com/emberjs/ember.js/blob/7dd361fd2fb5dfb531bdafea081831fa8eb878e5/packages/%40ember/routing/route.ts#L1685)).
- The defaults are in the definition, not in Ember. Ember sees no default, so it does not
  convert a value. The package gives `undefined` for a default value, and Ember removes it from
  the URL.

## The quirk list

This is a first list. It is the first answer to the open question of the one-pager: "Which query
param quirks need a fix?". Each quirk is in the stock router of ember-source 7.4.2 (commit
`7dd361f`). Each quirk links to the source that causes it. Each quirk has a test of stock
Ember and a test with the package, in [tests/quirks.test.ts](tests/quirks.test.ts),
[tests/ember.test.ts](tests/ember.test.ts) and [tests/codecs.test.ts](tests/codecs.test.ts).

### 1. Ember removes each query param that no route or controller declares

- Stock: after `router.transitionTo({ queryParams: { page: '3' } })`, `currentURL` is
  `/search`, but `currentRoute.queryParams` is `{ page: '3' }`. The model hook gets no query
  params. This is the central quirk.
- Source: at the end of each transition, `finalizeQueryParamChange` puts only the declared
  params into the URL ([route.ts#L2218-L2278](https://github.com/emberjs/ember.js/blob/7dd361fd2fb5dfb531bdafea081831fa8eb878e5/packages/%40ember/routing/route.ts#L2218-L2278),
  [router_js router.ts#L677](https://github.com/emberjs/ember.js/blob/7dd361fd2fb5dfb531bdafea081831fa8eb878e5/packages/router_js/lib/router.ts#L677)).
- With the package: `routeQueryParams(definition)` declares each key on the route.
- Tests: quirks.test.ts, "Quirk 1".

### 2. The type of a value comes from the default value on the controller

- Stock: for a number default, `?page=abc` is `NaN`, `?page=` is `0` and `?page=0x10` is `16`.
  For a boolean default, `?open=1` is `false`. With no default, each value is a string.
- Source: `_deserializeQueryParam` ([router.ts#L1055-L1066](https://github.com/emberjs/ember.js/blob/7dd361fd2fb5dfb531bdafea081831fa8eb878e5/packages/%40ember/routing/router.ts#L1055-L1066))
  and `typeOf(defaultValue)` ([route.ts#L1721](https://github.com/emberjs/ember.js/blob/7dd361fd2fb5dfb531bdafea081831fa8eb878e5/packages/%40ember/routing/route.ts#L1721)).
- With the package: each codec rejects a bad value, and the param uses its default.
- Tests: quirks.test.ts, "Quirk 2"; codecs.test.ts.

### 3. An array param is JSON in the URL, and a bad value throws

- Stock: Ember writes `?tags=%5B%22x%22%2C%22y%22%5D`. For a value that is not JSON
  (`?tags=x,y` or `?tags[]=x&tags[]=y`), `JSON.parse` throws a `SyntaxError` and the
  transition fails.
- Source: `_serializeQueryParam` and `_deserializeQueryParam`
  ([router.ts#L1009-L1016](https://github.com/emberjs/ember.js/blob/7dd361fd2fb5dfb531bdafea081831fa8eb878e5/packages/%40ember/routing/router.ts#L1009-L1016),
  [router.ts#L1063](https://github.com/emberjs/ember.js/blob/7dd361fd2fb5dfb531bdafea081831fa8eb878e5/packages/%40ember/routing/router.ts#L1063)).
- With the package: `list(codec)` writes `?tags=x,y`. It reads both forms. A bad value gives the
  default.
- Tests: quirks.test.ts, "Quirk 3"; ember.test.ts, "reads a list in the forms a=1,2 and
  a[]=1&a[]=2".

### 4. A `Date` default goes into the URL as a long local text

- Stock: Ember writes `String(date)`, in the time zone of the browser:
  `?from=Mon%20Jun%2001%202026%2000%3A00%3A00%20GMT%2B0000%20(...)`. A visit to
  `?from=2026-06-01` gives the string `'2026-06-01'`, not a `Date`.
- Source: `` `${value}` ``, and no case for a date in `_deserializeQueryParam`
  ([router.ts#L1009-L1066](https://github.com/emberjs/ember.js/blob/7dd361fd2fb5dfb531bdafea081831fa8eb878e5/packages/%40ember/routing/router.ts#L1009-L1066)).
- With the package: `date` writes `yyyy-mm-dd` and reads a `Date`, with no time zone drift.
- Tests: quirks.test.ts, "Quirk 4"; codecs.test.ts, "in each time zone".

### 5. A param is sticky

- Stock: back on a route, Ember brings back the last value of each param, for each model:
  `/posts/1?page=2`, then `/posts/2`, then `/posts/1` gives `/posts/1?page=2` again.
- Source: `_hydrateUnsuppliedQueryParams` reads the cache
  ([router.ts#L1306-L1365](https://github.com/emberjs/ember.js/blob/7dd361fd2fb5dfb531bdafea081831fa8eb878e5/packages/%40ember/routing/router.ts#L1306-L1365)). See also
  [the guides](https://guides.emberjs.com/release/routing/query-params/#toc_sticky-query-param-values).
- With the package: `toRouter(values)` and `update` give each key, with `undefined` for a
  default, so no old value comes back.
- Tests: quirks.test.ts, "Quirk 5"; ember.test.ts, "makes links and transitions to the route
  with no sticky values".

### 6. `urlFor` does not write the URL that `transitionTo` writes

- Stock: `urlFor('search', { queryParams: { page: 1 } })` keeps the default value
  (`/search?page=1`), and the transition removes it (`/search`). `urlFor` writes an array as
  `?tags[]=x&tags[]=y`, and the route cannot read this form (quirk 3). `currentRoute.queryParams`
  has each default as a string, such as `'1'` and `'[]'`. The router service docs say that
  `transitionTo` keeps a default value in the URL
  ([RFC 95](https://github.com/emberjs/rfcs/blob/master/text/0095-router-service.md#query-parameter-semantics)).
  In 7.4.2, the URL does not have it.
- Source: `urlFor` gives the params to the URL generator as they are
  ([router_js router.ts#L945-L963](https://github.com/emberjs/ember.js/blob/7dd361fd2fb5dfb531bdafea081831fa8eb878e5/packages/router_js/lib/router.ts#L945-L963),
  [route-recognizer#L608-L631](https://github.com/tildeio/route-recognizer/blob/v0.3.4/lib/route-recognizer.ts#L608-L631)). The transition removes a default
  ([route.ts#L2270](https://github.com/emberjs/ember.js/blob/7dd361fd2fb5dfb531bdafea081831fa8eb878e5/packages/%40ember/routing/route.ts#L2270)). The docs:
  [router-service.ts#L195](https://github.com/emberjs/ember.js/blob/7dd361fd2fb5dfb531bdafea081831fa8eb878e5/packages/%40ember/routing/router-service.ts#L195).
- With the package: `toRouter(values)` gives the same strings to `urlFor` and to
  `transitionTo`. `values` parses `currentRoute.queryParams` into typed values.
- Tests: quirks.test.ts, "Quirk 6".

### 7. A change of query params only does not run the model hook again

- Stock: only `refreshModel: true` on the declaration runs the model hook again.
- Source: `queryParamsDidChange`
  ([route.ts#L2162-L2186](https://github.com/emberjs/ember.js/blob/7dd361fd2fb5dfb531bdafea081831fa8eb878e5/packages/%40ember/routing/route.ts#L2162-L2186)), and the
  [API docs of Route queryParams](https://api.emberjs.com/ember/release/classes/Route/properties/queryParams?anchor=queryParams).
- With the package: `routeQueryParams(definition, { refreshModel: true })` sets the option on
  each key.
- Tests: ember.test.ts, "runs the model hook again only with refreshModel".

### Not fixed

- The Ember URL parser reads a key with no value (`?q`) as `"true"`, a `+` as a space, and a bad
  percent escape as `""`
  ([route-recognizer#L460](https://github.com/tildeio/route-recognizer/blob/v0.3.4/lib/route-recognizer.ts#L460),
  [#L645](https://github.com/tildeio/route-recognizer/blob/v0.3.4/lib/route-recognizer.ts#L645)).
  So `?q` gives `q: 'true'` for `string`. Test: quirks, "Not fixed".
- The option `as` (a different name in the URL) is not available. The key of the definition is
  the name in the URL.
- The package cannot see if a route declares the keys. Without `routeQueryParams`, `update`
  changes `currentRoute.queryParams` but not the URL (quirk 1).

## License

MIT. See [LICENSE](https://github.com/ember-workbench/veneer/blob/main/LICENSE).
