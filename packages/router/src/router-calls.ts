// Finds the router class of an Ember router file, and its `Router.map(...)` calls.
import type { Expression, File } from '@babel/parser'

// The Babel node types come from the types that @babel/parser exports.
export type Statement = File['program']['body'][number]
export type Of<T, K extends string> = Extract<T, { type: K }>
export type CallExpression = Of<Expression, 'CallExpression'>
type Callee = CallExpression['callee']
type ImportDeclaration = Of<Statement, 'ImportDeclaration'>
type ImportSpecifier = ImportDeclaration['specifiers'][number]
type VariableDeclaration = Of<Statement, 'VariableDeclaration'>

/** The modules that export the Ember router class. */
const ROUTER_MODULES = new Set(['@ember/routing/router', '@embroider/router'])

/** `import X from ...` or `import { default as X } from ...`. */
const isDefaultImport = (specifier: ImportSpecifier): boolean =>
  specifier.type === 'ImportDefaultSpecifier' ||
  (specifier.type === 'ImportSpecifier' &&
    specifier.imported.type === 'Identifier' &&
    specifier.imported.name === 'default')

const isRouterImport = (statement: Statement): statement is ImportDeclaration =>
  statement.type === 'ImportDeclaration' && ROUTER_MODULES.has(statement.source.value)

/** The local names of the Ember router class that the file imports. */
function routerBases(program: Statement[]): Set<string> {
  const bases = new Set<string>()
  for (const statement of program.filter(isRouterImport)) {
    for (const specifier of statement.specifiers.filter(isDefaultImport)) {
      bases.add(specifier.local.name)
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

/** A name that a top-level statement declares, and whether it is a router. */
interface Declared {
  name: string
  router: boolean
  isClass: boolean
}

/** The declaration of a statement, without its `export`. */
const declarationOf = (statement: Statement) =>
  statement.type === 'ExportDefaultDeclaration' || statement.type === 'ExportNamedDeclaration'
    ? statement.declaration
    : statement

const declaredVariables = (
  declaration: VariableDeclaration,
  extendsBase: (node: Callee | null | undefined) => boolean,
): Declared[] =>
  declaration.declarations.flatMap(({ id, init }) =>
    id.type !== 'Identifier' || !init
      ? []
      : [{ name: id.name, router: isRouterValue(init, extendsBase), isClass: false }],
  )

/** The names that a top-level statement declares. */
function declared(
  statement: Statement,
  extendsBase: (node: Callee | null | undefined) => boolean,
): Declared[] {
  const declaration = declarationOf(statement)
  if (!declaration) return []
  if (declaration.type === 'ClassDeclaration') {
    if (!declaration.id) return []
    return [
      { name: declaration.id.name, router: extendsBase(declaration.superClass), isClass: true },
    ]
  }
  if (declaration.type !== 'VariableDeclaration') return []
  return declaredVariables(declaration, extendsBase)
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
export function mapCalls(program: Statement[]): CallExpression[] {
  const routers = routerNames(program)
  const calls: CallExpression[] = []
  for (const statement of program) {
    if (statement.type !== 'ExpressionStatement') continue
    const call = statement.expression
    if (call.type === 'CallExpression' && isMapCall(call, routers)) calls.push(call)
  }
  return calls
}
