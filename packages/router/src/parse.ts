import {
  parse,
  type Expression,
  type File,
  type ParseError,
  type ParserPlugin,
} from '@babel/parser'
import {
  buildRouteMap,
  isReadablePath,
  type RouteDsl,
  type RouteEntry,
  type RouteNode,
  type RouteOptions,
  type RouteWarning,
  type SourceLocation,
} from './route-map.js'
import { mapCalls, type CallExpression, type Of, type Statement } from './router-calls.js'

type Argument = CallExpression['arguments'][number]
type FunctionExpression = Of<Expression, 'FunctionExpression'>
type ObjectExpression = Of<Expression, 'ObjectExpression'>
type ObjectProperty = Of<ObjectExpression['properties'][number], 'ObjectProperty'>
/** A value that can be the name, the options or the callback of a route. */
type Value = Argument | ObjectProperty['value']
interface Located {
  loc?: { start: { line: number; column: number } } | null
}

export interface ParseOptions {
  /** The name of the router file. A `.js`, `.mjs` or `.cjs` file is JavaScript, else TypeScript. */
  filename?: string
  /**
   * Ember sets this when the app has a module-based resolver (ember-resolver), as most apps do.
   * Then each route also gets the substates `<name>_loading` and `<name>_error`. Default: true.
   * See `_hasModuleBasedResolver` in @ember/routing/router.js.
   */
  enableLoadingSubstates?: boolean
}

export interface RouterMap {
  /** The application route and the routes below it. */
  tree: RouteNode
  /** Each route that Ember can go to by its name, in the order of the names. */
  routes: RouteEntry[]
  /** The forms that veneer-routes cannot read, with their places. */
  warnings: RouteWarning[]
}

/** The router file is not valid JavaScript or TypeScript. */
export class RouterSyntaxError extends Error {
  constructor(
    message: string,
    readonly line: number,
    readonly column: number,
  ) {
    super(message)
    this.name = 'RouterSyntaxError'
  }
}

const where = (node: Located): SourceLocation => ({
  line: node.loc?.start.line ?? 1,
  column: (node.loc?.start.column ?? 0) + 1,
})

/** A string literal, or a template literal with no expressions. */
function stringOf(node: Value | ObjectProperty['key']): string | undefined {
  if (node.type === 'StringLiteral') return node.value
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? undefined
  }
  return undefined
}

/** The expression inside `x as T`, `x satisfies T` and `x!`. */
function unwrap(node: Value): Value {
  let current = node
  while (
    current.type === 'TSAsExpression' ||
    current.type === 'TSSatisfiesExpression' ||
    current.type === 'TSNonNullExpression'
  ) {
    current = current.expression
  }
  return current
}

const isParseError = (error: unknown): error is ParseError =>
  error instanceof SyntaxError && 'loc' in error && 'pos' in error

function parseFile(source: string, filename: string | undefined): File {
  const javascript = filename !== undefined && /\.[cm]?js$/.test(filename)
  const plugins: ParserPlugin[] = javascript
    ? ['decorators-legacy']
    : ['typescript', 'decorators-legacy']
  try {
    return parse(source, { sourceType: 'module', plugins })
  } catch (error) {
    if (!isParseError(error)) throw error
    const message = error.message.replace(/ \(\d+:\d+\)$/, '')
    throw new RouterSyntaxError(message, error.loc.line, error.loc.column + 1)
  }
}

/** The `this.<method>(...)` call of a statement, if it is one. */
function thisCall(statement: Statement): { method: string; call: CallExpression } | undefined {
  if (statement.type !== 'ExpressionStatement') return undefined
  const call = statement.expression
  if (call.type !== 'CallExpression' || call.callee.type !== 'MemberExpression') return undefined
  const { object, property, computed } = call.callee
  if (object.type !== 'ThisExpression' || computed || property.type !== 'Identifier') {
    return undefined
  }
  return { method: property.name, call }
}

class Reader {
  readonly warnings: RouteWarning[] = []

  warn(node: Located, message: string): void {
    this.warnings.push({ message, ...where(node) })
  }

  /** The body of a map callback, with `dsl` as `this`. */
  body(dsl: RouteDsl, callback: FunctionExpression): void {
    for (const statement of callback.body.body) {
      if (statement.type === 'EmptyStatement') continue
      const found = thisCall(statement)
      if (found?.method === 'route') this.route(dsl, found.call)
      else this.skipStatement(statement, found?.method === 'mount' ? found.call : undefined)
    }
  }

  /** Warns for a statement that is not `this.route()`. `mount` is its `this.mount()` call. */
  private skipStatement(statement: Statement, mount: CallExpression | undefined): void {
    if (!mount) {
      this.warn(
        statement,
        `veneer-routes reads only this.route() calls in a map callback. It skips this ${statement.type}.`,
      )
      return
    }
    const engine = mount.arguments[0]
    const name = engine ? stringOf(engine) : undefined
    this.warn(
      statement,
      `this.mount() mounts the engine '${name ?? '?'}'. veneer-routes does not read engines: its routes are not in the types.`,
    )
  }

  /** `this.route(name, options?, callback?)`, as `DSLImpl#route` reads its arguments. */
  route(dsl: RouteDsl, call: CallExpression): void {
    const args = call.arguments.map(unwrap)
    const name = this.routeName(call, args)
    if (name === undefined || !this.nameIsValid(call, name)) return

    const { options, callback } = this.routeArgs(name, args)
    if (!options) return
    const path = options.path ?? `/${name}`
    // A route with a callback, and each route with substates, also has an error route: its path
    // has the name.
    const hasError = callback !== undefined || dsl.enableLoadingSubstates
    if (!this.pathsAreValid(call, name, hasError ? [path, `/${name}_error`] : [path])) return

    dsl.route(name, options, callback && this.childRoutes(name, callback), { loc: where(call) })
  }

  /** The name in the arguments of `this.route()`, or undefined when the route must be skipped. */
  private routeName(call: CallExpression, args: Value[]): string | undefined {
    if (args.some(arg => arg.type === 'SpreadElement')) {
      this.warn(call, 'A spread argument is not supported. veneer-routes skips this route.')
      return undefined
    }
    const [first] = args
    if (!first || args.length > 3) {
      this.warn(
        call,
        'this.route() takes a name, then options or a callback, or both. veneer-routes skips this route.',
      )
      return undefined
    }
    const name = stringOf(first)
    if (name === undefined) {
      this.warn(call, 'The route name is not a string literal. veneer-routes skips this route.')
    }
    return name
  }

  private pathsAreValid(call: CallExpression, name: string, paths: string[]): boolean {
    const bad = paths.find(path => !isReadablePath(path))
    if (bad === undefined) return true
    this.warn(
      call,
      `The path '${bad}' of route '${name}' has a bad percent escape. Ember cannot read it. veneer-routes skips this route.`,
    )
    return false
  }

  /** The function that reads the routes in the callback of a route. */
  private childRoutes(name: string, callback: Value): (child: RouteDsl) => void {
    if (callback.type === 'FunctionExpression') return child => this.body(child, callback)
    // Ember calls each function (`isCallback`), so the route has its index, loading and error
    // routes. Its own routes are not known.
    this.warn(
      callback,
      `The callback of route '${name}' is not a function expression. Ember gives the DSL to the callback as \`this\`, which an arrow function does not get. veneer-routes does not read its routes.`,
    )
    return () => {}
  }

  /** The two rules that dsl.js asserts for a route name. */
  private nameIsValid(call: CallExpression, name: string): boolean {
    if (name.includes(':')) {
      this.warn(
        call,
        `Ember does not permit ':' in the route name '${name}'. Use the path option. veneer-routes skips this route.`,
      )
      return false
    }
    if (name === 'basic' || name === 'application') {
      this.warn(
        call,
        `Ember does not permit the route name '${name}'. veneer-routes skips this route.`,
      )
      return false
    }
    return true
  }

  /** The options and the callback of a route, from its arguments after the name. */
  private routeArgs(
    name: string,
    args: Value[],
  ): { options: RouteOptions | undefined; callback: Value | undefined } {
    const [, second, third] = args
    if (!second) return { options: {}, callback: undefined }
    if (args.length !== 3 && isFunction(second)) return { options: {}, callback: second }
    const callback = args.length === 3 ? third : undefined
    const options = second.type === 'ObjectExpression' ? this.options(name, second) : undefined
    if (second.type !== 'ObjectExpression') this.notOptions(name, second)
    return { options, callback }
  }

  notOptions(name: string, node: Value): void {
    this.warn(
      node,
      `The options of route '${name}' are not an object literal. veneer-routes skips this route.`,
    )
  }

  /** The `path` and `resetNamespace` options, or undefined when they cannot be read. */
  options(name: string, object: ObjectExpression): RouteOptions | undefined {
    const options: RouteOptions = {}
    for (const property of object.properties) {
      if (!this.readOption(name, property, options)) return undefined
    }
    return options
  }

  /** Reads one option into `options`. It is false when the route must be skipped. */
  private readOption(
    name: string,
    property: ObjectExpression['properties'][number],
    options: RouteOptions,
  ): boolean {
    if (property.type === 'SpreadElement' || property.computed) {
      const problem =
        property.type === 'SpreadElement'
          ? `A spread in the options of route '${name}' is not supported.`
          : `The options of route '${name}' have a computed key.`
      this.warn(property, `${problem} veneer-routes skips this route.`)
      return false
    }
    const value = property.type === 'ObjectProperty' ? unwrap(property.value) : undefined
    return this.readKey(name, { property, value, key: keyOf(property) }, options)
  }

  private readKey(name: string, option: OptionEntry, options: RouteOptions): boolean {
    const { property, key } = option
    if (key === 'path') return this.readPath(name, option, options)
    if (key === 'resetNamespace') return this.readReset(name, option, options)
    if (key !== 'overrideNameAssertion') {
      this.warn(property, `Ember does not use the option '${key ?? '?'}' of route '${name}'.`)
    }
    return true
  }

  private readPath(name: string, { property, value }: OptionEntry, options: RouteOptions): boolean {
    const path = value ? stringOf(value) : undefined
    if (path === undefined) {
      this.warn(
        value ?? property,
        `The path of route '${name}' is not a string literal. veneer-routes skips this route.`,
      )
      return false
    }
    options.path = path
    return true
  }

  private readReset(
    name: string,
    { property, value }: OptionEntry,
    options: RouteOptions,
  ): boolean {
    if (value?.type !== 'BooleanLiteral') {
      this.warn(
        value ?? property,
        `The resetNamespace option of route '${name}' is not true or false. veneer-routes skips this route.`,
      )
      return false
    }
    options.resetNamespace = value.value
    return true
  }
}

/** One property of the options object, with its key and its value when it has one. */
interface OptionEntry {
  property: Located
  key: string | undefined
  value: Value | undefined
}

const keyOf = ({ key }: Pick<ObjectProperty, 'key'>): string | undefined =>
  key.type === 'Identifier' ? key.name : stringOf(key)

const isFunction = (node: Value): boolean =>
  node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression'

/**
 * Reads the route map of an Ember router file (`app/router.ts` or `app/router.js`): each
 * `Router.map(function () { this.route(...) })` call. The result has the routes that Ember
 * adds too: application, index, loading and error.
 */
export function parseRouter(source: string, options: ParseOptions = {}): RouterMap {
  const file = parseFile(source, options.filename)
  const program = file.program.body
  const reader = new Reader()
  const calls = mapCalls(program)
  if (calls.length === 0) {
    reader.warnings.push({
      message: 'The file has no Router.map(function () { ... }) call.',
      line: 1,
      column: 1,
    })
  }
  const built = buildRouteMap(
    dsl => {
      for (const call of calls) {
        const [callback] = call.arguments
        if (callback?.type === 'FunctionExpression' && call.arguments.length === 1) {
          reader.body(dsl, callback)
        } else {
          reader.warn(
            callback ?? call,
            'Router.map takes a function expression here. veneer-routes cannot read this argument.',
          )
        }
      }
    },
    {
      enableLoadingSubstates: options.enableLoadingSubstates ?? true,
      warn: warning => reader.warnings.push(warning),
    },
  )
  const warnings = reader.warnings.sort((a, b) => a.line - b.line || a.column - b.column)
  return { ...built, warnings }
}
