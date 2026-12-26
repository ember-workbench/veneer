// A model of the route map that Ember builds from `Router.map`. It does the same steps as Ember,
// in the same order, so the names, the URLs and the dynamic segments are the same:
//
// 1. The DSL: ember-source/dist/dev/packages/@ember/routing/lib/dsl.js (`DSLImpl`), and
//    `EmberRouter#setupRouter` in @ember/routing/router.js (the `application` route).
// 2. The nesting: `map` and `eachRoute` in ember-source/dist/dev/packages/route-recognizer/index.js.
//    A level keeps one route for each path: the last route with that path.
// 3. The names: `Router#map` in ember-source/dist/dev/packages/router_js/index.js. Each leaf
//    route has a name. A parent route has a name when the routes below it have the path "/" or
//    "", or a name that ends in ".index".
// 4. The segments: `parse` in route-recognizer (":id" is dynamic, "*path" is a star segment).

/** What made a route. */
export type RouteKind = 'application' | 'route' | 'index' | 'loading' | 'error'

/** A place in the router file. Lines and columns start at 1. */
export interface SourceLocation {
  line: number
  column: number
}

/** A dynamic segment: `:id` is `{ name: 'id', kind: 'dynamic' }`, `*path` is a star segment. */
export interface Segment {
  name: string
  kind: 'dynamic' | 'star'
}

/** A route in the route tree. */
export interface RouteNode {
  /** The full name, as `transitionTo` takes it: `admin.users`. */
  name: string
  /** The path of the route in its parent: `/users`. The default is `/<name>`. */
  path: string
  /** The URL pattern from the root to this route: `/admin/users`. */
  url: string
  /** The dynamic segments in the path of the route itself. */
  segments: Segment[]
  kind: RouteKind
  /** True for a route that Ember adds and that the router file does not have. */
  implicit: boolean
  /** True when Ember can go to the route by its name (`router.hasRoute(name)`). */
  routable: boolean
  /** The `this.route()` call of the route. `null` for a route that Ember adds. */
  loc: SourceLocation | null
  children: RouteNode[]
}

/** A route that Ember can go to by its name. */
export interface RouteEntry {
  name: string
  /** The URL pattern that `urlFor(name)` fills: `/posts/:post_id/comments/:comment_id`. */
  url: string
  /** The params that the `model` hook of the route gets: its own dynamic segments. */
  params: string[]
  /**
   * The models that `transitionTo(name, ...models)` takes, in order. Each item is one model:
   * the dynamic segments of one route from the root to this route. A model object fills all
   * the segments of its route. An id (a string or a number) fills one segment.
   */
  models: string[][]
  kind: RouteKind
  implicit: boolean
  loc: SourceLocation | null
}

export interface RouteWarning {
  message: string
  line: number
  column: number
}

export interface RouteOptions {
  path?: string | undefined
  resetNamespace?: boolean | undefined
}

/** One `match(path).to(name, children)` of the DSL. */
interface Match {
  path: string
  name: string
  children: Match[] | undefined
  kind: RouteKind
  loc: SourceLocation | null
}

/** Where a route comes from: its `this.route()` call, and its kind when Ember adds it. */
export interface RouteOrigin {
  loc?: SourceLocation | null | undefined
  kind?: RouteKind | undefined
}

const localKind = (name: string): RouteKind =>
  name === 'index' || name === 'loading' || name === 'error' ? name : 'route'

/**
 * The DSL that a `Router.map` callback gets as `this`, as `DSLImpl` in dsl.js. Engines
 * (`this.mount`) are not in the model.
 */
export class RouteDsl {
  readonly matches: Match[] = []
  private explicitIndex = false

  constructor(
    readonly parent: string | null,
    readonly enableLoadingSubstates: boolean,
  ) {}

  /** `this.route(name, options, callback)`. `callback` gets the DSL of the child routes. */
  route(
    name: string,
    options: RouteOptions,
    callback: ((dsl: RouteDsl) => void) | undefined,
    origin: RouteOrigin,
  ): void {
    const { loc = null, kind = localKind(name) } = origin
    const dummyErrorRoute = `/_unused_dummy_error_path_route_${name}/:error`
    if (this.enableLoadingSubstates) {
      createRoute(this, `${name}_loading`, {
        options: { resetNamespace: options.resetNamespace },
        kind: 'loading',
      })
      createRoute(this, `${name}_error`, {
        options: { resetNamespace: options.resetNamespace, path: dummyErrorRoute },
        kind: 'error',
      })
    }
    if (callback) {
      const child = new RouteDsl(
        fullName(this, name, options.resetNamespace),
        this.enableLoadingSubstates,
      )
      createRoute(child, 'loading', { options: {}, kind: 'loading' })
      createRoute(child, 'error', { options: { path: dummyErrorRoute }, kind: 'error' })
      callback(child)
      createRoute(this, name, { options, kind, children: child.generate(), loc })
    } else {
      createRoute(this, name, { options, kind, loc })
    }
  }

  push(match: Match): void {
    const parts = match.name.split('.')
    if (match.path === '' || match.path === '/' || parts[parts.length - 1] === 'index') {
      this.explicitIndex = true
    }
    this.matches.push(match)
  }

  generate(): Match[] {
    if (!this.explicitIndex) this.route('index', { path: '/' }, undefined, { kind: 'index' })
    return this.matches
  }
}

const canNest = (dsl: RouteDsl): boolean => dsl.parent !== 'application'

function fullName(dsl: RouteDsl, name: string, resetNamespace: boolean | undefined): string {
  return canNest(dsl) && resetNamespace !== true ? `${dsl.parent}.${name}` : name
}

interface NewRoute {
  options: RouteOptions
  kind: RouteKind
  children?: Match[] | undefined
  loc?: SourceLocation | null
}

function createRoute(dsl: RouteDsl, name: string, route: NewRoute): void {
  const { options, kind, children, loc = null } = route
  dsl.push({
    path: typeof options.path === 'string' ? options.path : `/${name}`,
    name: fullName(dsl, name, options.resetNamespace),
    children,
    kind,
    loc,
  })
}

interface Level {
  routes: Map<string, Match>
  children: Map<string, Level>
}

/** Warns when `match` takes the place of a route with a different name. */
function warnReplaced(
  replaced: Match | undefined,
  match: Match,
  warn: (warning: RouteWarning) => void,
): void {
  if (!replaced || replaced.name === match.name) return
  // Two routes that Ember adds do not have the same path, so one of them has a place.
  const loc = match.loc ?? replaced.loc
  if (!loc) return
  warn({
    message: `The routes '${replaced.name}' and '${match.name}' have the same path '${match.path}'. Ember keeps only '${match.name}'.`,
    ...loc,
  })
}

/** The `Matcher` of route-recognizer: one route and one child level for each path. */
function level(matches: Match[], warn: (warning: RouteWarning) => void): Level {
  const result: Level = { routes: new Map(), children: new Map() }
  for (const match of matches) {
    warnReplaced(result.routes.get(match.path), match, warn)
    // A Map keeps the place of a key that it sets again, as an object does.
    result.routes.set(match.path, match)
    if (match.children) result.children.set(match.path, level(match.children, warn))
  }
  return result
}

/** `eachRoute` of route-recognizer: each path from the root to a leaf route. */
function eachRoute(base: Match[], from: Level, chains: Match[][]): void {
  for (const [path, match] of from.routes) {
    const chain = [...base, match]
    const nested = from.children.get(path)
    if (nested) eachRoute(chain, nested, chains)
    else chains.push(chain)
  }
}

interface Part {
  kind: 'static' | 'dynamic' | 'star'
  value: string
}

const RESERVED = /%|\//g
/** `normalizeSegment` of route-recognizer. */
const normalize = (segment: string): string =>
  segment.length < 3 || !segment.includes('%')
    ? segment
    : decodeURIComponent(segment).replace(RESERVED, encodeURIComponent)

/** False for a path that Ember cannot read: `normalizeSegment` throws for a bad percent escape. */
export function isReadablePath(path: string): boolean {
  try {
    for (const segment of path.split('/')) normalize(segment.replace(/^[:*]/, ''))
    return true
  } catch {
    return false
  }
}

/** `parse` of route-recognizer, without the empty segments. */
function parts(path: string): Part[] {
  const route = path.startsWith('/') ? path.slice(1) : path
  const result: Part[] = []
  for (const part of route.split('/')) {
    if (part === '') continue
    if (part.startsWith(':')) result.push({ kind: 'dynamic', value: part.slice(1) })
    else if (part.startsWith('*')) result.push({ kind: 'star', value: part.slice(1) })
    else result.push({ kind: 'static', value: normalize(part) })
  }
  return result
}

const segmentsOf = (path: string): Segment[] =>
  parts(path).flatMap(part =>
    part.kind === 'static' ? [] : [{ name: part.value, kind: part.kind }],
  )

function urlOf(chain: Match[]): string {
  const all = chain.flatMap(match => parts(match.path))
  if (all.length === 0) return '/'
  const sigil = { static: '', dynamic: ':', star: '*' }
  return all.map(part => `/${sigil[part.kind]}${part.value}`).join('')
}

export interface BuiltRouteMap {
  /**
   * The application route and the routes below it. With `enableLoadingSubstates`, Ember also
   * adds `application_loading` and `application_error` next to the application route: they are
   * in `routes`, not in the tree.
   */
  tree: RouteNode
  /** Each route that Ember can go to by its name, in the order of the names. */
  routes: RouteEntry[]
}

/** A route with a name, and the chain from the root that Ember goes to for the name. */
interface NamedRoute {
  chain: Match[]
  match: Match
}

/** `Router#map` of router_js: the name of each route, with the chain that it goes to. */
function namedRoutes(chains: Match[][]): Map<string, NamedRoute> {
  const named = new Map<string, NamedRoute>()
  for (const chain of chains) {
    for (let i = chain.length - 1, proceed = true; i >= 0 && proceed; --i) {
      const match = chain[i]!
      named.set(match.name, { chain, match })
      proceed = match.path === '/' || match.path === '' || match.name.endsWith('.index')
    }
  }
  return named
}

/** The tree node of each route in the chains, with its children. */
function routeNodes(chains: Match[][], named: Map<string, NamedRoute>): Map<Match, RouteNode> {
  const nodes = new Map<Match, RouteNode>()
  for (const chain of chains) {
    chain.forEach((match, i) => {
      if (nodes.has(match)) return
      const node: RouteNode = {
        name: match.name,
        path: match.path,
        url: urlOf(chain.slice(0, i + 1)),
        segments: segmentsOf(match.path),
        kind: match.kind,
        implicit: match.loc === null,
        routable: named.get(match.name)?.match === match,
        loc: match.loc,
        children: [],
      }
      nodes.set(match, node)
      if (i > 0) nodes.get(chain[i - 1]!)!.children.push(node)
    })
  }
  return nodes
}

const segmentNames = (match: Match): string[] => segmentsOf(match.path).map(segment => segment.name)

const routeEntry = ({ chain, match }: NamedRoute): RouteEntry => ({
  name: match.name,
  url: urlOf(chain),
  params: segmentNames(match),
  models: chain.map(segmentNames).filter(names => names.length > 0),
  kind: match.kind,
  implicit: match.loc === null,
  loc: match.loc,
})

/**
 * Builds the route map. `define` gets the DSL of the `application` route, as each `Router.map`
 * callback does.
 */
export function buildRouteMap(
  define: (dsl: RouteDsl) => void,
  options: { enableLoadingSubstates: boolean; warn: (warning: RouteWarning) => void },
): BuiltRouteMap {
  // EmberRouter#setupRouter: `dsl.route('application', { path: '/', resetNamespace: true,
  // overrideNameAssertion: true }, ...)`.
  const root = new RouteDsl(null, options.enableLoadingSubstates)
  root.route('application', { path: '/', resetNamespace: true }, define, { kind: 'application' })
  const chains: Match[][] = []
  eachRoute([], level(root.generate(), options.warn), chains)

  const named = namedRoutes(chains)
  const nodes = routeNodes(chains, named)
  const routes = [...named.values()]
    .map(routeEntry)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  // The application route always has child routes (at least loading, error and index), so a
  // chain goes through it.
  const tree = nodes.get(root.matches.find(match => match.kind === 'application')!)!
  return { tree, routes }
}
