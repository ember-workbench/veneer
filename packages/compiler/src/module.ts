import { Preprocessor } from 'content-tag'
import {
  applyEdits,
  isHelperName,
  locator,
  needs,
  Scanner,
  type Edit,
  type HelperName,
  type LiteralKind,
  type Position,
  type PrivateScope,
} from './scan.js'
import { codeOnly } from './script.js'
import { sourceMap, type SourceMap } from './source-map.js'

export interface TransformOptions {
  /**
   * Adds `import { array, hash } from '@ember/helper'` (only the helpers that the literals use,
   * and not the helpers that the module imports) to a .gjs or .gts module. ember-source 7.4.2
   * has "array" and "hash" as keywords in strict mode, so it does not need the import. An
   * older Ember can need it. The default is `false`.
   *
   * The `concat` helper of a template string and the `get` helper of a private name are not
   * keywords in ember-source 7.4.2, so the transform always imports them when a template needs
   * them.
   */
  importHelpers?: boolean
}

/**
 * The helpers that ember-source 7.4.2 has as keywords in strict mode, from `keywordNames` in
 * node_modules/ember-source/dist/dev/packages/@ember/template-compiler/lib/plugins/
 * auto-import-builtins.js. "concat" and "get" are not keywords.
 */
const STRICT_KEYWORDS: ReadonlySet<HelperName> = new Set(['array', 'hash'])

/** A literal, or a path with a private name, that is not in a different literal. */
export interface LiteralLocation extends Position {
  kind: LiteralKind
}

export interface TransformResult {
  code: string
  /** `true` when the code is not the same as the source. */
  changed: boolean
  /** The source map of the change, or `null` when there is no change. */
  map: SourceMap | null
  /**
   * Each literal and each path with a private name that is not in a different literal, in the
   * order of the source.
   */
  literals: LiteralLocation[]
}

/**
 * Rewrites the array literals, the object literals and the template strings in the template text
 * of a template: `[a, b]` becomes `(array a b)`, `{ a: 1 }` becomes `(hash a=1)` and
 * `` `a ${b}` `` becomes `(concat "a " b)`. The newlines do not change. Throws a `LiteralError`
 * for a literal that cannot become a helper call. In strict mode, `concat` must be in scope: this
 * function adds no import (`transformModule` does).
 */
export function rewriteLiterals(template: string): string {
  const scanner = new Scanner(template)
  scanner.template(0, template.length)
  return applyEdits(template, scanner.edits)
}

let preprocessor: Preprocessor | undefined

/**
 * Rewrites the literals in a module. In a .gjs or .gts module, only the text in each
 * `<template>` changes. A .hbs module is all template text. Other modules do not change. A
 * query after the file name (`?import`) does not change the kind of module.
 *
 * In the `<template>` of a class body, a path with a private name (`this.#count`) calls an
 * accessor function: the transform declares `let __veneer_private_count;` at the start of the
 * module, and sets it in a static block before the template:
 * `static { __veneer_private_count = (o) => o.#count; }`.
 */
export function transformModule(
  source: string,
  filename: string,
  options: TransformOptions = {},
): TransformResult {
  const path = filename.split('?')[0] ?? filename
  const unchanged = { code: source, changed: false, map: null, literals: [] }
  const scanner = scanFile(source, path, options)
  if (!scanner || scanner.edits.length === 0) {
    return unchanged
  }
  const edits: Edit[] = [...scanner.edits].sort((a, b) => a.start - b.start)
  const position = locator(source)
  return {
    code: applyEdits(source, edits),
    changed: true,
    map: sourceMap(source, edits, path),
    literals: scanner.literals.map(literal => ({
      kind: literal.kind,
      ...position(literal.offset),
    })),
  }
}

/** Scans the templates of a file, or gives undefined for a file that has none to scan. */
function scanFile(source: string, path: string, options: TransformOptions): Scanner | undefined {
  if (/\.hbs$/.test(path)) {
    const scanner = new Scanner(source, path)
    scanner.template(0, source.length)
    return scanner
  }
  return /\.g[jt]s$/.test(path) ? scanScript(source, path, options) : undefined
}

/** Scans the `<template>` tags of a .gjs or .gts module, and adds the header edit. */
function scanScript(source: string, path: string, options: TransformOptions): Scanner | undefined {
  if (!source.includes('<template')) {
    return undefined
  }
  const scanner = new Scanner(source, path)
  preprocessor ??= new Preprocessor()
  const parsed = preprocessor.parse(source, { filename: path })
  const ranges = parsed.map(template => ({
    start: template.contentRange.startUtf16Codepoint,
    end: template.contentRange.endUtf16Codepoint,
  }))
  const privates = new Accessors(
    source,
    parsed.map(template => ({
      start: template.range.startUtf16Codepoint,
      end: template.range.endUtf16Codepoint,
    })),
    /\.gts$/.test(path),
  )
  for (const [index, template] of parsed.entries()) {
    const range = ranges[index]!
    const scope =
      template.type === 'class-member' ? privates.scope(template.range.startUtf16Codepoint) : null
    scanner.template(range.start, range.end, scope)
  }
  const header = importHeader({ source, ranges }, scanner, options) + privates.declaration()
  if (header !== '') {
    scanner.edits.unshift({ start: importPoint(source), end: importPoint(source), text: header })
  }
  scanner.edits.push(...privates.staticBlocks())
  return scanner
}

/** The import of the helpers that the templates need and the module does not have. */
function importHeader(text: ModuleText, scanner: Scanner, options: TransformOptions): string {
  if (scanner.used.size === 0) {
    return ''
  }
  const helpers = moduleHelpers(text, scanner)
  const missing = (['array', 'concat', 'get', 'hash'] as const).filter(
    helper =>
      scanner.used.has(helper) &&
      !helpers.has(helper) &&
      (options.importHelpers || !STRICT_KEYWORDS.has(helper)),
  )
  return missing.length > 0 ? `import { ${missing.join(', ')} } from '@ember/helper';` : ''
}

/** The source of a module, and the ranges of the template text in it. */
interface ModuleText {
  source: string
  ranges: { start: number; end: number }[]
}

interface Binding {
  local: string
  imported: string
  from: string | undefined
  offset: number
}

/**
 * Gives the helpers that the module imports from '@ember/helper' with their own names. Stops
 * when a different local name "array", "hash", "concat" or "get" hides a helper that a template
 * needs: in strict mode a local name comes before the keyword (`hasLocal` in
 * auto-import-builtins.js of ember-source 7.4.2,
 * https://github.com/emberjs/ember.js/blob/v7.4.2/packages/%40ember/template-compiler/lib/plugins/auto-import-builtins.ts),
 * and the template uses a local name before the import that the transform adds.
 * The check reads the imports and the declarations at the start of a line. It is not a parser.
 */
function moduleHelpers({ source, ranges }: ModuleText, scanner: Scanner): Set<HelperName> {
  // The JavaScript of the module, with spaces in place of the template text.
  let script = source
  for (const { start, end } of ranges) {
    script =
      script.slice(0, start) + source.slice(start, end).replace(/[^\n]/g, ' ') + script.slice(end)
  }
  const helpers = new Set<HelperName>()
  for (const binding of bindings(script)) {
    const helper = binding.local
    if (!isHelperName(helper) || !scanner.used.has(helper)) {
      continue
    }
    if (binding.from === '@ember/helper' && binding.imported === helper) {
      helpers.add(helper)
      continue
    }
    scanner.fail(
      binding.offset,
      `The local name "${helper}" hides the ${helper} helper that ${needs(helper)} in a template needs. Rename the local name.`,
    )
  }
  return helpers
}

function* bindings(script: string): Generator<Binding> {
  yield* importBindings(script)
  yield* declaredBindings(script)
}

function* importBindings(script: string): Generator<Binding> {
  const imports = /\bimport\s+(?!type\s)([^'";]*?)\s*\bfrom\s*(['"])([^'"]*)\2/g
  for (let match = imports.exec(script); match; match = imports.exec(script)) {
    const clause = match[1]!
    const clauseStart = match.index + match[0].indexOf(clause)
    yield* clauseBindings(clause, match[3]!, clauseStart)
  }
}

/** The bindings of the clause of an import: the default, the namespace and the named names. */
function* clauseBindings(clause: string, from: string, clauseStart: number): Generator<Binding> {
  const head = /^([\w$]+)/.exec(clause)
  if (head) {
    yield { local: head[1]!, imported: 'default', from, offset: clauseStart }
  }
  const namespace = /\*\s*as\s+([\w$]+)/.exec(clause)
  if (namespace) {
    const offset = clauseStart + namespace.index + namespace[0].length - namespace[1]!.length
    yield { local: namespace[1]!, imported: '*', from, offset }
  }
  const braces = /\{([^}]*)\}/.exec(clause)
  if (braces) {
    yield* namedBindings(braces[1]!, from, clauseStart + braces.index + 1)
  }
}

/** The bindings of the names in the braces of an import: `{ a, b as c }`. */
function* namedBindings(names: string, from: string, start: number): Generator<Binding> {
  let offset = start
  for (const part of names.split(',')) {
    const spec = /^(\s*)(type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(part)
    if (spec && !spec[2]) {
      const local = spec[4] ?? spec[3]!
      const at = spec[4] ? part.lastIndexOf(spec[4]) : spec[1]!.length
      yield { local, imported: spec[3]!, from, offset: offset + at }
    }
    offset += part.length + 1
  }
}

/** The bindings that a declaration at the start of a line makes: `const get = ...`. */
function* declaredBindings(script: string): Generator<Binding> {
  const declarations =
    /^(?:export\s+)?(?:(?:const|let|var|class)\s+|(?:async\s+)?function(?:\s*\*\s*|\s+))(array|hash|concat|get)(?![\w$])/gm
  for (let match = declarations.exec(script); match; match = declarations.exec(script)) {
    const local = match[1]!
    const offset = match.index + match[0].length - local.length
    yield { local, imported: local, from: undefined, offset }
  }
}

/** The offset after the hashbang and the comments at the start of a module. */
function importPoint(source: string): number {
  let at = source.startsWith('#!') ? source.indexOf('\n') + 1 || source.length : 0
  for (;;) {
    while (at < source.length && /\s/.test(source[at]!)) at += 1
    const after = commentEnd(source, at)
    if (after === at) {
      return at
    }
    at = after
  }
}

/** The offset after the comment at `at`, or `at` when no comment starts there. */
function commentEnd(source: string, at: number): number {
  if (source.startsWith('//', at)) {
    const end = source.indexOf('\n', at)
    return end === -1 ? source.length : end
  }
  if (source.startsWith('/*', at)) {
    const end = source.indexOf('*/', at + 2)
    return end === -1 ? source.length : end + 2
  }
  return at
}

/**
 * The accessor functions of the private names that the templates of a module read. Each class
 * body with a template that reads a private name gets a static block with an accessor for each
 * name: only code in the class body can read a private name (ECMAScript, "Private Names":
 * https://tc39.es/ecma262/#sec-private-names). The accessor is a variable of the module, so
 * the template has it in scope, in the implicit form of RFC 931 (`eval`) and in the explicit
 * form (`scope`). The template calls the accessor as a helper: a plain function is a helper with
 * the default helper manager (`FunctionHelperManager` in ember-source 7.4.2,
 * dist/dev/packages/shared-chunks/api-PyzZqscb.js), which calls it with the positional args.
 */
class Accessors {
  /** The JavaScript of the module, with spaces in place of the templates, strings and comments. */
  private code: string | undefined
  /** For each class body (the offset of its "{"): the static block offset, and the accessors. */
  private readonly classes = new Map<number, { at: number; names: Map<string, string> }>()
  private readonly taken = new Set<string>()
  private readonly source: string
  private readonly templates: readonly { start: number; end: number }[]
  private readonly typed: boolean

  constructor(source: string, templates: { start: number; end: number }[], typed: boolean) {
    this.source = source
    this.templates = templates
    this.typed = typed
  }

  /** The private names of a class-member template at `start`: the names of each class around it. */
  scope(start: number): PrivateScope {
    let body = -1
    let names: Set<string> | undefined
    const load = (): Set<string> => {
      if (names) {
        return names
      }
      const code = this.script()
      const bodies = classBodies(code, start)
      body = bodies[0] ?? -1
      names = new Set(bodies.flatMap(open => declaredNames(code, open)))
      return names
    }
    return {
      has: name => load().has(name),
      accessor: name => {
        load()
        let entry = this.classes.get(body)
        if (!entry) {
          entry = { at: start, names: new Map() }
          this.classes.set(body, entry)
        }
        let binding = entry.names.get(name)
        if (binding === undefined) {
          binding = this.unique(`__veneer_private_${name}`)
          entry.names.set(name, binding)
        }
        return binding
      },
    }
  }

  /** The declaration of the accessors at the start of the module, or "". */
  declaration(): string {
    const bindings = [...this.classes.values()].flatMap(entry => [...entry.names.values()])
    if (bindings.length === 0) {
      return ''
    }
    // In TypeScript, a `let` with no type and no value has an implicit `any` type, which
    // `noImplicitAny` does not allow. The accessor gives the value of a private name, and no type
    // outside the class can name it.
    const type = this.typed ? ': (o: any) => any' : ''
    return `let ${bindings.map(binding => binding + type).join(', ')};`
  }

  /** The edits that add a static block before the first template of each class that needs it. */
  staticBlocks(): Edit[] {
    return [...this.classes.values()].map(entry => {
      const accessors = [...entry.names].map(([name, binding]) => `${binding} = (o) => o.#${name};`)
      return { start: entry.at, end: entry.at, text: `static { ${accessors.join(' ')} } ` }
    })
  }

  private script(): string {
    if (this.code === undefined) {
      let script = this.source
      for (const { start, end } of this.templates) {
        script =
          script.slice(0, start) +
          this.source.slice(start, end).replace(/[^\n]/g, ' ') +
          script.slice(end)
      }
      this.code = codeOnly(script)
    }
    return this.code
  }

  /** A name that the module does not use, from `base`: `base`, `base_2`, `base_3`... */
  private unique(base: string): string {
    const used = (name: string) =>
      this.taken.has(name) ||
      new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'u').test(this.source)
    let name = base
    for (let n = 2; used(name); n += 1) name = `${base}_${n}`
    this.taken.add(name)
    return name
  }
}

// The code before a class body: `class`, then no "{", "}", ";" or "=".
const CLASS_HEADER = /\bclass\b[^{};=]*$/

/**
 * The offsets of the "{" of the class bodies around `at` in `code`, from the inner to the outer.
 * The first is the body of the class of a class-member template at `at`. A different "{" around
 * it is a class body when the code before it is `class`, then no "{", "}", ";" or "=": a name and
 * an `extends` clause (with no object type in it).
 */
function classBodies(code: string, at: number): number[] {
  const bodies: number[] = []
  let depth = 0
  for (let i = at - 1; i >= 0; i -= 1) {
    const char = code[i]
    if (char === '}') {
      depth += 1
    }
    if (char !== '{') {
      continue
    }
    if (depth > 0) {
      depth -= 1
    } else if (bodies.length === 0 || CLASS_HEADER.test(code.slice(0, i))) {
      bodies.push(i)
    }
  }
  return bodies
}

// A private name: "#" and an IdentifierName (https://tc39.es/ecma262/#prod-PrivateIdentifier).
const PRIVATE_NAME = /#([\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*)/uy
// The `in` of `#name in object`.
const IN = /\s*in(?![\w$])/y

/**
 * The private names that the class body at `open` declares: a "#name" in the body, not in a
 * method or a different class. A "#name" after a "." reads a name, and a "#name" before `in`
 * tests one: they do not declare it.
 */
function declaredNames(code: string, open: number): string[] {
  const names: string[] = []
  let depth = 0
  for (let i = open + 1; i < code.length; i += 1) {
    const char = code[i]
    depth += braceDelta(char)
    if (depth < 0) {
      break
    }
    if (char !== '#' || depth !== 0) {
      continue
    }
    PRIVATE_NAME.lastIndex = i
    const name = PRIVATE_NAME.exec(code)
    if (!name) {
      continue
    }
    if (declares(code, open, name)) {
      names.push(name[1]!)
    }
    i += name[0].length - 1
  }
  return names
}

/** The change of the brace depth that `char` makes. */
const braceDelta = (char: string | undefined): number => (char === '{' ? 1 : char === '}' ? -1 : 0)

/** True when the "#name" at `at` declares the name: it does not come after a "." or before `in`. */
function declares(code: string, open: number, name: RegExpExecArray): boolean {
  let before = name.index - 1
  while (before > open && /\s/.test(code[before]!)) before -= 1
  IN.lastIndex = name.index + name[0].length
  return code[before] !== '.' && !IN.test(code)
}
