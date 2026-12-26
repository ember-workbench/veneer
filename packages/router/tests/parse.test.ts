import { describe, expect, it } from 'vitest'
import { parseRouter, RouterSyntaxError, type RouteEntry, type RouterMap } from '@veneer-ts/router'

// A router file, as an app has it. `body` is the body of the Router.map callback.
const routerFile = (body: string) => `import EmberRouter from '@ember/routing/router'
import config from 'my-app/config/environment'

export default class Router extends EmberRouter {
  location = config.locationType
  rootURL = config.rootURL
}

Router.map(function () {
${body}
})
`
// The first line of `body` is line 10 of `routerFile(body)`.
const BODY_LINE = 10

const parseBody = (body: string, substates = false) =>
  parseRouter(routerFile(body), { filename: 'app/router.js', enableLoadingSubstates: substates })

/** The names of the routes that an app goes to: not the loading and error substates. */
const names = (map: RouterMap) =>
  map.routes.filter(route => route.kind !== 'loading' && route.kind !== 'error').map(r => r.name)

function entry(map: RouterMap, name: string): RouteEntry {
  const found = map.routes.find(route => route.name === name)
  if (!found) throw new Error(`no route ${name} in ${map.routes.map(r => r.name).join(', ')}`)
  return found
}

describe('parseRouter: the routes', () => {
  it('reads top-level routes and adds the routes that Ember adds', () => {
    const map = parseBody(
      `  this.route('about')\n  this.route('post', { path: '/posts/:post_id' })`,
    )
    expect(map.warnings).toEqual([])
    expect(map.routes.map(route => route.name)).toEqual([
      'about',
      'application',
      'error',
      'index',
      'loading',
      'post',
    ])
    expect(entry(map, 'about')).toEqual({
      name: 'about',
      url: '/about',
      params: [],
      models: [],
      kind: 'route',
      implicit: false,
      loc: { line: BODY_LINE, column: 3 },
    })
    expect(entry(map, 'post')).toMatchObject({
      url: '/posts/:post_id',
      params: ['post_id'],
      models: [['post_id']],
      loc: { line: BODY_LINE + 1, column: 3 },
    })
  })

  it('adds the application route, and the index, loading and error routes of the app', () => {
    const map = parseBody(`  this.route('about')`)
    expect(entry(map, 'application')).toEqual({
      name: 'application',
      url: '/',
      params: [],
      models: [],
      kind: 'application',
      implicit: true,
      loc: null,
    })
    expect(entry(map, 'index')).toMatchObject({ url: '/', kind: 'index', implicit: true })
    expect(entry(map, 'loading')).toMatchObject({ url: '/loading', kind: 'loading' })
    // Ember gives each error substate a path that no URL uses (dsl.js, `dummyErrorRoute`).
    expect(entry(map, 'error')).toMatchObject({
      url: '/_unused_dummy_error_path_route_application/:error',
      params: ['error'],
      kind: 'error',
      implicit: true,
    })
  })

  it('reads nested routes, with the full name and the full URL', () => {
    const map = parseBody(`  this.route('admin', function () {
    this.route('users')
    this.route('user', { path: '/users/:user_id' })
  })`)
    expect(names(map)).toEqual([
      'admin',
      'admin.index',
      'admin.user',
      'admin.users',
      'application',
      'index',
    ])
    expect(entry(map, 'admin')).toMatchObject({ url: '/admin', models: [], implicit: false })
    expect(entry(map, 'admin.index')).toMatchObject({
      url: '/admin',
      kind: 'index',
      implicit: true,
    })
    expect(entry(map, 'admin.users')).toMatchObject({ url: '/admin/users', models: [] })
    expect(entry(map, 'admin.user')).toMatchObject({
      url: '/admin/users/:user_id',
      models: [['user_id']],
      loc: { line: BODY_LINE + 2, column: 5 },
    })
    expect(entry(map, 'admin.loading')).toMatchObject({ url: '/admin/loading', kind: 'loading' })
    expect(entry(map, 'admin.error')).toMatchObject({
      url: '/admin/_unused_dummy_error_path_route_admin/:error',
      kind: 'error',
    })
  })

  it('gives one model for each route with dynamic segments, from the root to the route', () => {
    const map = parseBody(`  this.route('post', { path: '/posts/:post_id' }, function () {
    this.route('comment', { path: '/comments/:comment_id' })
  })`)
    expect(entry(map, 'post.comment')).toMatchObject({
      url: '/posts/:post_id/comments/:comment_id',
      params: ['comment_id'],
      models: [['post_id'], ['comment_id']],
    })
    expect(entry(map, 'post')).toMatchObject({ params: ['post_id'], models: [['post_id']] })
    expect(entry(map, 'post.index')).toMatchObject({ params: [], models: [['post_id']] })
  })

  it('gives one model for a route with two dynamic segments', () => {
    const map = parseBody(`  this.route('archive', { path: '/archive/:year/:month' })`)
    expect(entry(map, 'archive')).toMatchObject({
      url: '/archive/:year/:month',
      params: ['year', 'month'],
      models: [['year', 'month']],
    })
  })

  it('reads a wildcard segment', () => {
    const map = parseBody(`  this.route('missing', { path: '/*path' })`)
    expect(entry(map, 'missing')).toMatchObject({ url: '/*path', models: [['path']] })
    const tree = map.tree.children.find(node => node.name === 'missing')
    expect(tree?.segments).toEqual([{ name: 'path', kind: 'star' }])
  })

  it('uses the name without the parent for resetNamespace, and keeps the URL of the parent', () => {
    const map = parseBody(`  this.route('admin', function () {
    this.route('users', { resetNamespace: true })
    this.route('logs', { resetNamespace: false })
  })`)
    expect(names(map)).toEqual([
      'admin',
      'admin.index',
      'admin.logs',
      'application',
      'index',
      'users',
    ])
    expect(entry(map, 'users')).toMatchObject({ url: '/admin/users' })
  })

  it('does not add an index route next to an explicit index route', () => {
    const map = parseBody(`  this.route('index', { path: '/home' })`)
    expect(entry(map, 'index')).toMatchObject({ url: '/home', kind: 'index', implicit: false })
    // router_js names a parent route only when its child has the path "/" or "" or a name that
    // ends in ".index" (router_js, Router#map). "index" has no dot, so "application" has no name.
    expect(names(map)).toEqual(['index'])
  })

  it('does not add an index route next to a route with the path "/" or ""', () => {
    const slash = parseBody(`  this.route('home', { path: '/' })`)
    expect(names(slash)).toEqual(['application', 'home'])
    expect(entry(slash, 'application')).toMatchObject({ url: '/' })
    const empty = parseBody(`  this.route('dashboard', function () {
    this.route('overview', { path: '' })
  })`)
    expect(names(empty)).toEqual(['application', 'dashboard', 'dashboard.overview', 'index'])
    expect(entry(empty, 'dashboard')).toMatchObject({ url: '/dashboard' })
  })

  it('names a parent with the URL of its child "index", as router_js does', () => {
    const map = parseBody(`  this.route('admin', function () {
    this.route('index', { path: '/home' })
  })`)
    expect(entry(map, 'admin')).toMatchObject({ url: '/admin/home' })
  })

  it('adds the <name>_loading and <name>_error routes for a module-based resolver', () => {
    const map = parseBody(`  this.route('about')`, true)
    expect(map.routes.map(route => route.name)).toEqual([
      'about',
      'about_error',
      'about_loading',
      'application',
      'application_error',
      'application_loading',
      'error',
      'index',
      'index_error',
      'index_loading',
      'loading',
    ])
    expect(entry(map, 'about_loading')).toMatchObject({ url: '/about_loading', kind: 'loading' })
    expect(entry(map, 'about_error')).toMatchObject({
      url: '/_unused_dummy_error_path_route_about/:error',
      kind: 'error',
    })
  })

  it('reads the routes of each Router.map call, in order', () => {
    const source = `import EmberRouter from '@ember/routing/router'
class Router extends EmberRouter {}
Router.map(function () {
  this.route('a')
})
Router.map(function () {
  this.route('b')
})
export default Router
`
    expect(names(parseRouter(source))).toEqual(['a', 'application', 'b', 'index'])
  })

  it('reads a name in a template literal with no expressions', () => {
    expect(names(parseBody('  this.route(`about`)'))).toEqual(['about', 'application', 'index'])
  })

  it('keeps the last route of two routes with the same path, as route-recognizer does', () => {
    const map = parseBody(`  this.route('a', { path: '/x' })\n  this.route('b', { path: '/x' })`)
    expect(names(map)).toEqual(['application', 'b', 'index'])
    expect(map.warnings).toEqual([
      {
        message: `The routes 'a' and 'b' have the same path '/x'. Ember keeps only 'b'.`,
        line: BODY_LINE + 1,
        column: 3,
      },
    ])
  })
})

describe('parseRouter: two routes with the same path', () => {
  it('gives the place of the first route when Ember adds the second route', () => {
    const map = parseBody(`  this.route('a', { path: '/b_loading' })\n  this.route('b')`, true)
    expect(map.warnings).toEqual([
      {
        message: `The routes 'a' and 'b_loading' have the same path '/b_loading'. Ember keeps only 'b_loading'.`,
        line: BODY_LINE,
        column: 3,
      },
    ])
  })

  it('does not warn for the same route two times', () => {
    expect(parseBody(`  this.route('a')\n  this.route('a')`).warnings).toEqual([])
  })
})

describe('parseRouter: the tree', () => {
  it('gives the routes as a tree, in the order of the router file', () => {
    const map = parseBody(`  this.route('about')
  this.route('admin', function () {
    this.route('users')
  })`)
    const shape = (node: RouterMap['tree']): unknown => ({
      [node.name]: node.children.map(shape),
    })
    expect(shape(map.tree)).toEqual({
      application: [
        { loading: [] },
        { error: [] },
        { about: [] },
        {
          admin: [
            { 'admin.loading': [] },
            { 'admin.error': [] },
            { 'admin.users': [] },
            { 'admin.index': [] },
          ],
        },
        { index: [] },
      ],
    })
    const admin = map.tree.children.find(node => node.name === 'admin')
    expect(admin).toMatchObject({
      path: '/admin',
      url: '/admin',
      kind: 'route',
      implicit: false,
      routable: true,
      loc: { line: BODY_LINE + 1, column: 3 },
    })
  })

  it('marks a route that Ember cannot go to by name', () => {
    const map = parseBody(`  this.route('index', { path: '/home' })`)
    expect(map.tree).toMatchObject({ name: 'application', routable: false })
  })
})

describe('parseRouter: the forms of a router file', () => {
  it('reads TypeScript', () => {
    const source = `import EmberRouter from '@ember/routing/router'
import type RouterService from '@ember/routing/router-service'
import config from 'my-app/config/environment'

export default class Router extends EmberRouter {
  location = config.locationType as string
  declare router: RouterService
  @service declare metrics: unknown
}

Router.map(function (this: unknown) {
  const unused: string = 'x'
  this.route('post', { path: '/posts/:post_id' } as const)
})
`
    const map = parseRouter(source, { filename: 'app/router.ts' })
    expect(names(map)).toEqual(['application', 'index', 'post'])
    expect(map.warnings).toEqual([
      {
        message:
          'veneer-routes reads only this.route() calls in a map callback. It skips this VariableDeclaration.',
        line: 12,
        column: 3,
      },
    ])
  })

  it('reads a classic router made with EmberRouter.extend', () => {
    const source = `import EmberRouter from '@ember/routing/router'
const Router = EmberRouter.extend({ location: 'none' })
Router.map(function () {
  this.route('about')
})
export default Router
`
    expect(names(parseRouter(source))).toEqual(['about', 'application', 'index'])
  })

  it('reads a router of @embroider/router', () => {
    const source = `import EmberRouter from '@embroider/router'
export default class AppRouter extends EmberRouter {}
AppRouter.map(function () {
  this.route('about')
})
`
    expect(names(parseRouter(source))).toEqual(['about', 'application', 'index'])
  })

  it('reads a router that is a class expression', () => {
    const source = `import EmberRouter from '@ember/routing/router'
export const Router = class extends EmberRouter {}
Router.map(function () {
  this.route('about')
})
`
    expect(names(parseRouter(source))).toEqual(['about', 'application', 'index'])
  })

  it('reads a router when the file imports the default as a named import', () => {
    const source = `import { default as Base } from '@ember/routing/router'
export default class Router extends Base {}
class Other {}
Other.map(function () {
  this.route('nope')
})
Router.map(function () {
  this.route('about')
})
`
    expect(names(parseRouter(source))).toEqual(['about', 'application', 'index'])
  })

  it('does not take a destructured declaration or an unnamed class as a router', () => {
    const source = `import EmberRouter from '@ember/routing/router'
const { Other } = EmberRouter
export default class extends EmberRouter {}
class Router extends EmberRouter {}
Other.map(function () {
  this.route('nope')
})
Router.map(function () {
  this.route('about')
})
`
    expect(names(parseRouter(source))).toEqual(['about', 'application', 'index'])
  })

  it('reads a router class with a base class from a module that it does not know', () => {
    const source = `import BaseRouter from 'my-app/lib/router'
export default class Router extends BaseRouter {}
Router.map(function () {
  this.route('about')
})
`
    expect(names(parseRouter(source))).toEqual(['about', 'application', 'index'])
  })

  it('reads a router with a base class in the same file', () => {
    const source = `import EmberRouter from '@ember/routing/router'
class BaseRouter extends EmberRouter {}
export default class Router extends BaseRouter {}
Router.map(function () {
  this.route('about')
})
`
    const map = parseRouter(source)
    expect(map.warnings).toEqual([])
    expect(names(map)).toEqual(['about', 'application', 'index'])
  })

  it('reads only the class that extends the router, of the classes and the variables', () => {
    const source = `import EmberRouter, { Other } from '@embroider/router'
let later
const Router = EmberRouter.extend({})
class NotARouter extends Other {}
NotARouter.map(function () {
  this.route('nope')
})
Router[map](function () {
  this.route('computed')
})
Router.map(function () {
  this.route('about')
})
`
    expect(names(parseRouter(source))).toEqual(['about', 'application', 'index'])
  })

  it('does not read a .map call on a value that is not a router', () => {
    const source = `import EmberRouter from '@ember/routing/router'
export default class Router extends EmberRouter {}
const list = [1, 2]
list.map(function () {
  this.route('nope')
})
Router.map(function () {})
`
    const map = parseRouter(source)
    expect(names(map)).toEqual(['application', 'index'])
    expect(map.warnings).toEqual([])
  })

  it('warns when the file has no Router.map call', () => {
    const map = parseRouter(
      `import EmberRouter from '@ember/routing/router'\nexport default class Router extends EmberRouter {}\n`,
    )
    expect(names(map)).toEqual(['application', 'index'])
    expect(map.warnings).toEqual([
      { message: 'The file has no Router.map(function () { ... }) call.', line: 1, column: 1 },
    ])
  })

  it('gives a syntax error with the line and the column', () => {
    const source = `import EmberRouter from '@ember/routing/router'\nRouter.map(function () {\n  this.route('a' 'b')\n})\n`
    let error: unknown
    try {
      parseRouter(source, { filename: 'app/router.js' })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(RouterSyntaxError)
    expect(error).toMatchObject({ line: 3, column: 18 })
    expect(String((error as Error).message)).toBe('Unexpected token, expected ","')
  })

  it('reads a .js file as JavaScript: TypeScript syntax is an error there', () => {
    const source = `import EmberRouter from '@ember/routing/router'
export default class Router extends EmberRouter {
  location: string = 'none'
}
`
    expect(() => parseRouter(source, { filename: 'app/router.js' })).toThrow(RouterSyntaxError)
    expect(parseRouter(source, { filename: 'app/router.ts' }).warnings).toHaveLength(1)
  })
})

describe('parseRouter: forms that it does not read', () => {
  const warningsOf = (body: string) => parseBody(body).warnings

  it('warns for a computed name, and skips the route', () => {
    const map = parseBody(`  const name = 'about'\n  this.route(name)\n  this.route('ok')`)
    expect(names(map)).toEqual(['application', 'index', 'ok'])
    expect(map.warnings).toContainEqual({
      message: 'The route name is not a string literal. veneer-routes skips this route.',
      line: BODY_LINE + 1,
      column: 3,
    })
    expect(warningsOf('  this.route(`about-${1}`)')).toEqual([
      {
        message: 'The route name is not a string literal. veneer-routes skips this route.',
        line: BODY_LINE,
        column: 3,
      },
    ])
  })

  it('warns for this.mount, and skips the engine', () => {
    const map = parseBody(`  this.mount('blog', { as: 'news' })\n  this.route('about')`)
    expect(names(map)).toEqual(['about', 'application', 'index'])
    expect(map.warnings).toEqual([
      {
        message:
          "this.mount() mounts the engine 'blog'. veneer-routes does not read engines: its routes are not in the types.",
        line: BODY_LINE,
        column: 3,
      },
    ])
  })

  it('warns for this.mount with a name that it cannot read', () => {
    const message =
      "this.mount() mounts the engine '?'. veneer-routes does not read engines: its routes are not in the types."
    expect(warningsOf(`  this.mount(ENGINE)`)[0]?.message).toBe(message)
    expect(warningsOf(`  this.mount()`)[0]?.message).toBe(message)
  })

  it('warns for options that are methods, and for a call of a computed method', () => {
    expect(warningsOf(`  this.route('post', { path() {} })`)).toEqual([
      {
        message:
          "The path of route 'post' is not a string literal. veneer-routes skips this route.",
        line: BODY_LINE,
        column: 24,
      },
    ])
    expect(warningsOf(`  this.route('post', { resetNamespace() {} })`)[0]?.message).toBe(
      "The resetNamespace option of route 'post' is not true or false. veneer-routes skips this route.",
    )
    expect(warningsOf(`  this.route('post', { 1: 'x' })`)[0]?.message).toBe(
      "Ember does not use the option '?' of route 'post'.",
    )
    expect(warningsOf(`  this.route('post', { overrideNameAssertion: true })`)).toEqual([])
    expect(warningsOf(`  this['route']('post')`)).toHaveLength(1)
  })

  it('reads an option with a quoted key', () => {
    expect(entry(parseBody(`  this.route('a', { 'path': '/b' })`), 'a').url).toBe('/b')
  })

  it('warns for a spread argument, and skips the route', () => {
    expect(warningsOf(`  this.route(...args)`)).toEqual([
      {
        message: 'A spread argument is not supported. veneer-routes skips this route.',
        line: BODY_LINE,
        column: 3,
      },
    ])
  })

  it('warns for a spread in the options, and skips the route', () => {
    const map = parseBody(`  this.route('post', { ...options, path: '/p/:id' })`)
    expect(names(map)).toEqual(['application', 'index'])
    expect(map.warnings).toEqual([
      {
        message:
          "A spread in the options of route 'post' is not supported. veneer-routes skips this route.",
        line: BODY_LINE,
        column: 24,
      },
    ])
  })

  it('warns for options that are not an object literal, and skips the route', () => {
    expect(warningsOf(`  this.route('post', options)`)).toEqual([
      {
        message:
          "The options of route 'post' are not an object literal. veneer-routes skips this route.",
        line: BODY_LINE,
        column: 22,
      },
    ])
  })

  it('warns for a path that is not a string literal, and skips the route', () => {
    expect(warningsOf(`  this.route('post', { path: PATH })`)).toEqual([
      {
        message:
          "The path of route 'post' is not a string literal. veneer-routes skips this route.",
        line: BODY_LINE,
        column: 30,
      },
    ])
    expect(warningsOf(`  this.route('post', { resetNamespace: yes })`)).toEqual([
      {
        message:
          "The resetNamespace option of route 'post' is not true or false. veneer-routes skips this route.",
        line: BODY_LINE,
        column: 40,
      },
    ])
    expect(warningsOf(`  this.route('post', { [key]: '/p' })`)).toEqual([
      {
        message: "The options of route 'post' have a computed key. veneer-routes skips this route.",
        line: BODY_LINE,
        column: 24,
      },
    ])
  })

  it('warns for a path with a bad percent escape, and skips the route', () => {
    const map = parseBody(`  this.route('sale', { path: '/100%' })\n  this.route('ok')`)
    expect(names(map)).toEqual(['application', 'index', 'ok'])
    expect(map.warnings).toEqual([
      {
        message:
          "The path '/100%' of route 'sale' has a bad percent escape. Ember cannot read it. veneer-routes skips this route.",
        line: BODY_LINE,
        column: 3,
      },
    ])
    // With no path option, the path is the name.
    expect(warningsOf(`  this.route('100%')`)[0]?.message).toContain("The path '/100%'")
    // The error route that Ember adds has the name in its path.
    const named = `  this.route('100%', { path: '/sale' })`
    expect(parseBody(named).warnings).toEqual([])
    expect(parseBody(named, true).warnings[0]?.message).toContain("The path '/100%_error'")
    expect(warningsOf(`  this.route('100%', { path: '/sale' }, function () {})`)).toHaveLength(1)
    // Ember decodes the name of a dynamic segment too.
    expect(warningsOf(`  this.route('a', { path: '/:id%zz' })`)).toHaveLength(1)
    // A good escape, and a short segment that Ember does not decode.
    expect(entry(parseBody(`  this.route('a', { path: '/a%20b/%' })`), 'a').url).toBe('/a b/%')
  })

  it('warns for an option that Ember does not use, and keeps the route', () => {
    const map = parseBody(`  this.route('post', { paht: '/p' })`)
    expect(names(map)).toEqual(['application', 'index', 'post'])
    expect(map.warnings).toEqual([
      {
        message: "Ember does not use the option 'paht' of route 'post'.",
        line: BODY_LINE,
        column: 24,
      },
    ])
  })

  it('warns for a callback that is an arrow function, and does not read its routes', () => {
    const map = parseBody(`  this.route('admin', () => {\n    this.route('users')\n  })`)
    // Ember calls the callback (isCallback), so admin has its index, loading and error routes.
    expect(names(map)).toEqual(['admin', 'admin.index', 'application', 'index'])
    expect(map.warnings).toEqual([
      {
        message:
          "The callback of route 'admin' is not a function expression. Ember gives the DSL to the callback as `this`, which an arrow function does not get. veneer-routes does not read its routes.",
        line: BODY_LINE,
        column: 23,
      },
    ])
  })

  it('warns for a statement that is not this.route(), and skips it', () => {
    const map = parseBody(
      `  if (config.blog) {\n    this.route('blog')\n  }\n  this.route('about')`,
    )
    expect(names(map)).toEqual(['about', 'application', 'index'])
    expect(map.warnings).toEqual([
      {
        message:
          'veneer-routes reads only this.route() calls in a map callback. It skips this IfStatement.',
        line: BODY_LINE,
        column: 3,
      },
    ])
  })

  it('warns for a name that Ember does not permit', () => {
    expect(warningsOf(`  this.route('post:id')`)).toEqual([
      {
        message:
          "Ember does not permit ':' in the route name 'post:id'. Use the path option. veneer-routes skips this route.",
        line: BODY_LINE,
        column: 3,
      },
    ])
    expect(warningsOf(`  this.route('basic')`)).toEqual([
      {
        message: "Ember does not permit the route name 'basic'. veneer-routes skips this route.",
        line: BODY_LINE,
        column: 3,
      },
    ])
  })

  it('warns for the wrong number of arguments', () => {
    expect(warningsOf(`  this.route()`)).toEqual([
      {
        message:
          'this.route() takes a name, then options or a callback, or both. veneer-routes skips this route.',
        line: BODY_LINE,
        column: 3,
      },
    ])
    expect(warningsOf(`  this.route('a', {}, function () {}, 1)`)).toHaveLength(1)
  })

  it('warns for a Router.map argument that is not a function expression', () => {
    const source = `import EmberRouter from '@ember/routing/router'
class Router extends EmberRouter {}
Router.map(defineRoutes)
`
    expect(parseRouter(source).warnings).toEqual([
      {
        message:
          'Router.map takes a function expression here. veneer-routes cannot read this argument.',
        line: 3,
        column: 12,
      },
    ])
  })
})
