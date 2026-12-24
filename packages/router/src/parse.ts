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

// The Babel node types come from the types that @babel/parser exports.
type Statement = File['program']['body'][number]
type Of<T, K extends string> = Extract<T, { type: K }>
type CallExpression = Of<Expression, 'CallExpression'>
type Argument = CallExpression['arguments'][number]
type Callee = CallExpression['callee']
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

/** The modules that export the Ember router class. */
const ROUTER_MODULES = new Set(['@ember/routing/router', '@embroider/router'])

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

/** The local names of the Ember router class that the file imports. */
function routerBases(program: Statement[]): Set<string> {
  const bases = new Set<string>()
  for (const statement of program) {
    if (statement.type !== 'ImportDeclaration' || !ROUTER_MODULES.has(statement.source.value)) {
      continue
    }
    for (const specifier of statement.specifiers) {
      const isDefault =
        specifier.type === 'ImportDefaultSpecifier' ||
        (specifier.type === 'ImportSpecifier' &&
          specifier.imported.type === 'Identifier' &&
          specifier.imported.name === 'default')
      if (isDefault) bases.add(specifier.local.name)
    }
  }
  return bases
}

/** `Base.extend(...)`, with `Base` the Ember router class. */
const isExtendCall = (
  init: Expression,
  extendsBase: (node: Callee | null | undefined) => boolean,
) =>
  init.type === 'CallExpression' &&
  init.callee.type === 'MemberExpression' &&
  extendsBase(init.callee.object) &&
  init.callee.property.type === 'Identifier' &&
  init.callee.property.name === 'extend'

/** The name that a top-level statement declares, and whether it is a router. */
function declared(
  statement: Statement,
  extendsBase: (node: Callee | null | undefined) => boolean,
): { name: string; router: boolean; isClass: boolean }[] {
  const declaration =
    statement.type === 'ExportDefaultDeclaration' || statement.type === 'ExportNamedDeclaration'
      ? statement.declaration
      : statement
  if (!declaration) return []
  if (declaration.type === 'ClassDeclaration') {
    if (!declaration.id) return []
    return [
      { name: declaration.id.name, router: extendsBase(declaration.superClass), isClass: true },
    ]
  }
  if (declaration.type !== 'VariableDeclaration') return []
  return declaration.declarations.flatMap(({ id, init }) =>
    id.type !== 'Identifier' || !init
      ? []
      : [{ name: id.name, router: isRouterValue(init, extendsBase), isClass: false }],
  )
}

const isRouterValue = (
  init: Expression,
  extendsBase: (node: Callee | null | undefined) => boolean,
): boolean =>
  (init.type === 'ClassExpression' && extendsBase(init.superClass)) ||
  isExtendCall(init, extendsBase)

/**
 * The names of the router classes in the file: each class that extends the Ember router, or that
 * extends a router class above it.
 */
function routerNames(program: Statement[]): Set<string> {
  const bases = routerBases(program)
  const extendsBase = (node: Callee | null | undefined): boolean =>
    node?.type === 'Identifier' && (bases.has(node.name) || routers.has(node.name))
  const routers = new Set<string>()
  const classes = new Set<string>()
  for (const statement of program) {
    for (const item of declared(statement, extendsBase)) {
      if (item.isClass) classes.add(item.name)
      if (item.router) routers.add(item.name)
    }
  }
  // A base class from a module that veneer-routes does not know: each class can be the router.
  return routers.size > 0 ? routers : classes
}

/** True for a call `<router>.map(...)`, with `<router>` a name in `routers`. */
function isMapCall(call: CallExpression, routers: Set<string>): boolean {
  if (call.callee.type !== 'MemberExpression') return false
  const { object, property, computed } = call.callee
  if (computed || property.type !== 'Identifier' || property.name !== 'map') return false
  return object.type === 'Identifier' && routers.has(object.name)
}

/** The `Router.map(...)` calls at the top of the file, in order. */
function mapCalls(program: Statement[], routers: Set<string>): CallExpression[] {
  const calls: CallExpression[] = []
  for (const statement of program) {
    if (statement.type !== 'ExpressionStatement') continue
    const call = statement.expression
    if (call.type === 'CallExpression' && isMapCall(call, routers)) calls.push(call)
  }
  return calls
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
      if (found?.method === 'route') {
        this.route(dsl, found.call)
      } else if (found?.method === 'mount') {
        const engine = found.call.arguments[0]
        const name = engine ? stringOf(engine) : undefined
        this.warn(
          statement,
          `this.mount() mounts the engine '${name ?? '?'}'. veneer-routes does not read engines: its routes are not in the types.`,
        )
      } else {
        this.warn(
          statement,
          `veneer-routes reads only this.route() calls in a map callback. It skips this ${statement.type}.`,
        )
      }
    }
  }

  /** `this.route(name, options?, callback?)`, as `DSLImpl#route` reads its arguments. */
  route(dsl: RouteDsl, call: CallExpression): void {
    const args = call.arguments.map(unwrap)
    if (args.some(arg => arg.type === 'SpreadElement')) {
      this.warn(call, 'A spread argument is not supported. veneer-routes skips this route.')
      return
    }
    const [first] = args
    if (!first || args.length > 3) {
      this.warn(
        call,
        'this.route() takes a name, then options or a callback, or both. veneer-routes skips this route.',
      )
      return
    }
    const name = stringOf(first)
    if (name === undefined) {
      this.warn(call, 'The route name is not a string literal. veneer-routes skips this route.')
      return
    }
    if (!this.nameIsValid(call, name)) return

    const { options, callback } = this.routeArgs(name, args)
    if (!options) return
    // A route with a callback, and each route with substates, also has an error route: its path
    // has the name.
    const hasError = callback !== undefined || dsl.enableLoadingSubstates
    const paths = [options.path ?? `/${name}`, ...(hasError ? [`/${name}_error`] : [])]
    const bad = paths.find(path => !isReadablePath(path))
    if (bad !== undefined) {
      this.warn(
        call,
        `The path '${bad}' of route '${name}' has a bad percent escape. Ember cannot read it. veneer-routes skips this route.`,
      )
      return
    }

    if (!callback) {
      dsl.route(name, options, undefined, { loc: where(call) })
      return
    }
    if (callback.type === 'FunctionExpression') {
      const body = callback
      dsl.route(name, options, child => this.body(child, body), { loc: where(call) })
      return
    }
    // Ember calls each function (`isCallback`), so the route has its index, loading and error
    // routes. Its own routes are not known.
    this.warn(
      callback,
      `The callback of route '${name}' is not a function expression. Ember gives the DSL to the callback as \`this\`, which an arrow function does not get. veneer-routes does not read its routes.`,
    )
    dsl.route(name, options, () => {}, { loc: where(call) })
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
    if (property.type === 'SpreadElement') {
      this.warn(
        property,
        `A spread in the options of route '${name}' is not supported. veneer-routes skips this route.`,
      )
      return false
    }
    if (property.computed) {
      this.warn(
        property,
        `The options of route '${name}' have a computed key. veneer-routes skips this route.`,
      )
      return false
    }
    const key = property.key.type === 'Identifier' ? property.key.name : stringOf(property.key)
    const value = property.type === 'ObjectProperty' ? unwrap(property.value) : undefined
    if (key === 'path') return this.readPath(name, { property, value }, options)
    if (key === 'resetNamespace') return this.readReset(name, { property, value }, options)
    if (key !== 'overrideNameAssertion') {
      this.warn(property, `Ember does not use the option '${key ?? '?'}' of route '${name}'.`)
    }
    return true
  }

  private readPath(name: string, option: OptionEntry, options: RouteOptions): boolean {
    const { property, value } = option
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

  private readReset(name: string, option: OptionEntry, options: RouteOptions): boolean {
    const { property, value } = option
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

/** One property of the options object, with its value when it has one. */
interface OptionEntry {
  property: Located
  value: Value | undefined
}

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
  const calls = mapCalls(program, routerNames(program))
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
