// The template rewrite: `(array a b)` becomes `[a, b]`, `(hash k=v)` becomes `{ k: v }` and
// `(concat "a" b)` becomes `` `a${b}` `` (a template string).
//
// @glimmer/syntax finds the calls. The rewrite changes only the text of each call, at the
// offsets that Glimmer gives, so the other text (formatting, comments) stays. A call changes
// only when the Veneer compiler gives back the same text: `rewriteLiterals(code)` must be the
// source, with a space after "{{" and before "}}" of each object that is a full mustache
// (`padding`). Glimmer ignores these spaces.
import { preprocess, type ASTv1 } from '@glimmer/syntax'
import { rewriteLiterals } from '@veneer-ts/compiler'

/** A helper that an array or object literal replaces. */
export type Helper = 'array' | 'hash'

export const HELPERS: readonly Helper[] = ['array', 'hash']

/** A helper that the rewrite can replace: `concat` becomes a template string. */
export type Kind = Helper | 'concat'

export interface RewriteOptions {
  /** The helpers to rewrite. The default is `array` and `hash`. */
  helpers?: ReadonlySet<Kind>
  /**
   * The helpers that the module binds to a different value (a .gjs or .gts module). A call of
   * such a name stays as it is.
   */
  shadowed?: ReadonlySet<string>
}

/** A call that the rewrite does not change, and the reason. */
export interface Skipped {
  /** Lines and columns start at 1. A column counts UTF-16 code units. */
  line: number
  column: number
  /** The text of the call. */
  call: string
  reason: string
}

export interface TemplateResult {
  /** The template text after the rewrite. */
  code: string
  /** The number of calls that changed. */
  rewritten: number
  /** The number of calls of each helper that changed. */
  rewrittenBy: Record<Kind, number>
  /**
   * The offsets in the source where the Veneer build of `code` has a space that the source does
   * not have: after "{{" and before "}}" of an object that is a full mustache.
   */
  padding: number[]
  skipped: Skipped[]
  /**
   * The paths that start with the name of each helper and that stay after the rewrite (calls,
   * values and block params). A .gjs or .gts module needs the import of a helper while this
   * count is not 0.
   */
  references: Record<Helper, number>
}

/** A template that Glimmer cannot parse. */
export class TemplateParseError extends SyntaxError {
  override name = 'TemplateParseError'
}

interface Range {
  start: number
  end: number
}

interface Pair {
  key: string
  keyStart: number
  keyEnd: number
  value: Range
}

/** How a `concat` call becomes a template string. */
interface StringPlan {
  /** For each param: its text in the template string, or `null` for a `${value}`. */
  texts: (string | null)[]
  /** The spaces after "${" and before "}" of each value. */
  lead: string[]
  trail: string[]
}

interface Call extends Range {
  helper: Kind
  /** `true` for a full mustache, `{{array 1}}`; `false` for a sub-expression, `(array 1)`. */
  whole: boolean
  pathStart: number
  pathEnd: number
  /** The offset of ")" or of the "}}" (or "~}}") that closes the call. */
  closeStart: number
  params: Range[]
  pairs: Pair[]
  /** The calls in this call that can change, and that are not in a different one of them. */
  children: Call[]
  /** The plan of a `concat` call. */
  string?: StringPlan
}

// A key of an object literal: the characters of a Handlebars ID, but not ":". This is the key
// rule of the Veneer compiler (`KEY_CHAR` in packages/compiler/src/scan.ts).
const KEY = /^[^\s!"#%&'()*+,./:;<=>@[\\\]^`{|}~]+$/

/**
 * Rewrites each `(array)` and `(hash)` call of a template that a literal can express. Throws a
 * `TemplateParseError` when Glimmer cannot parse the template.
 */
export function rewriteTemplate(source: string, options: RewriteOptions = {}): TemplateResult {
  return new TemplateRewrite(source, options).run()
}

class TemplateRewrite {
  private readonly source: string
  private readonly helpers: ReadonlySet<Kind>
  private readonly shadowed: ReadonlySet<string>
  private readonly calls: Call[] = []
  private readonly skipped: (Skipped & { offset: number })[] = []
  private readonly references: Record<Helper, number> = { array: 0, hash: 0 }
  private readonly blockParams = new Set<string>()
  private readonly accepted = new Set<Call>()
  private readonly position: (offset: number) => { line: number; column: number }

  constructor(source: string, options: RewriteOptions) {
    this.source = source
    this.helpers = options.helpers ?? new Set(HELPERS)
    this.shadowed = options.shadowed ?? new Set()
    this.position = locator(source)
  }

  run(): TemplateResult {
    const ast = parseTemplate(this.source)
    this.collectBlockParams(ast)
    this.visit(ast, null)
    const roots = nest(this.calls)
    this.acceptCalls(roots)
    const { code, padding } = this.emitAll(roots)
    const rewrittenBy: Record<Kind, number> = { array: 0, hash: 0, concat: 0 }
    for (const call of this.accepted) {
      if (call.helper !== 'concat') this.references[call.helper] -= 1
      rewrittenBy[call.helper] += 1
    }
    return {
      code,
      rewritten: this.accepted.size,
      rewrittenBy,
      padding,
      skipped: this.skipped
        .sort((a, b) => a.offset - b.offset)
        .map(({ line, column, call, reason }) => ({ line, column, call, reason })),
      references: this.references,
    }
  }

  /** Accepts each call that the Veneer compiler gives back as it is in the source. */
  private acceptCalls(roots: Call[]): void {
    // Outer calls first: an outer call can change with its inner calls as they are.
    for (const call of [...this.calls].sort((a, b) => a.start - b.start)) {
      this.accepted.add(call)
      const { code, padding } = this.emitAll(roots)
      if (!this.roundTrips(code, padding)) {
        this.accepted.delete(call)
        this.skipAt(
          call,
          'the Veneer compiler does not give back the same text (spaces that a literal cannot keep)',
        )
      }
    }
  }

  private roundTrips(code: string, padding: readonly number[]): boolean {
    try {
      return rewriteLiterals(code) === insertSpaces(this.source, padding)
    } catch {
      return false
    }
  }

  private collectBlockParams(node: ASTv1.Node): void {
    if (node.type === 'Block' || node.type === 'ElementNode') {
      for (const name of node.blockParams) this.blockParams.add(name)
    }
    for (const child of childrenOf(node)) this.collectBlockParams(child)
  }

  private visit(node: ASTv1.Node, parent: ASTv1.Node | null): void {
    if (node.type === 'PathExpression') this.reference(node.head)
    if (node.type === 'ElementNode') this.reference(node.path.head)
    if (node.type === 'SubExpression' || node.type === 'MustacheStatement') {
      this.consider(node, parent)
    }
    for (const child of childrenOf(node)) this.visit(child, node)
  }

  private reference(head: ASTv1.PathHead): void {
    if (head.type === 'VarHead' && (head.name === 'array' || head.name === 'hash')) {
      this.references[head.name] += 1
    }
  }

  /** The name of the helper that the node calls, when the rewrite looks at it. */
  private helperOf(node: ASTv1.SubExpression | ASTv1.MustacheStatement): Kind | null {
    const path = node.path
    if (path.type !== 'PathExpression' || path.head.type !== 'VarHead' || path.tail.length > 0) {
      return null
    }
    const name = path.head.name
    if ((name !== 'array' && name !== 'hash' && name !== 'concat') || !this.helpers.has(name)) {
      return null
    }
    return name
  }

  /**
   * A full mustache in the text of the template, or in an attribute with text, is not an
   * argument value. A mustache with no arguments can be a value, not a call: `{{hash}}`.
   */
  private considerText(
    node: ASTv1.SubExpression | ASTv1.MustacheStatement,
    range: Range,
    paramCount: number,
  ): void {
    if (paramCount > 0 || node.hash.pairs.length > 0) {
      this.skipAt(
        range,
        'a call that is a full mustache in the text of the template stays as it is',
      )
    }
  }

  /** Adds the call to the calls that can change, or tells why it cannot. */
  private consider(
    node: ASTv1.SubExpression | ASTv1.MustacheStatement,
    parent: ASTv1.Node | null,
  ): void {
    const name = this.helperOf(node)
    if (name === null) return
    const range = span(node)
    const params = node.params.map(span)
    if (name === 'concat') return this.considerConcat(node, range, params)
    const whole = node.type === 'MustacheStatement'
    if (whole && parent?.type !== 'AttrNode') return this.considerText(node, range, params.length)
    const reason = this.literalSkipReason(name, node, params.length)
    if (reason !== undefined) return this.skipAt(range, reason)
    const literal = this.literalPairs(node.hash.pairs)
    if (typeof literal === 'string') return this.skipAt(range, literal)
    this.calls.push({ ...callOf(name, node), params, pairs: literal })
  }

  /** Why a call of `array` or `hash` stays as it is, or `undefined` when a literal can go. */
  private literalSkipReason(
    name: Kind,
    node: ASTv1.SubExpression | ASTv1.MustacheStatement,
    paramCount: number,
  ): string | undefined {
    const whole = node.type === 'MustacheStatement'
    const pairCount = node.hash.pairs.length
    const rules: [boolean, string][] = [
      [
        this.shadowed.has(name),
        `the module binds "${name}" to a different value: a literal needs the ${name} helper`,
      ],
      [
        this.blockParams.has(name),
        `the template has a block param "${name}", and the Veneer compiler stops for it`,
      ],
      [whole && node.trusting, 'a triple-stash stays as it is'],
      [
        whole && paramCount === 0 && pairCount === 0,
        'a full mustache with no arguments can be a value, not a call',
      ],
      [name === 'array' && pairCount > 0, 'an array literal cannot have a named argument'],
      [name === 'hash' && paramCount > 0, 'an object literal cannot have a positional argument'],
    ]
    return rules.find(([hit]) => hit)?.[1]
  }

  /** The pairs of an object literal, or the reason why a pair is not a key of one. */
  private literalPairs(pairs: readonly ASTv1.HashPair[]): Pair[] | string {
    const keys = new Set<string>()
    const literalPairs: Pair[] = []
    for (const pair of pairs) {
      const keyStart = span(pair).start
      const keyEnd = keyStart + pair.key.length
      if (!KEY.test(pair.key) || this.source.slice(keyStart, keyEnd) !== pair.key) {
        return `"${pair.key}" is not a key of an object literal`
      }
      if (keys.has(pair.key)) return `the key "${pair.key}" occurs two times`
      keys.add(pair.key)
      literalPairs.push({ key: pair.key, keyStart, keyEnd, value: span(pair.value) })
    }
    return literalPairs
  }

  /** Why a `concat` call stays as it is, or `undefined` when a template string can go. */
  private concatSkipReason(
    node: ASTv1.SubExpression | ASTv1.MustacheStatement,
    paramCount: number,
  ): string | undefined {
    const rules: [boolean, string][] = [
      [
        this.shadowed.has('concat'),
        `the module has no import of concat from '@ember/helper', or binds "concat" to a different value`,
      ],
      [
        this.blockParams.has('concat'),
        'the template has a block param "concat", and the Veneer compiler stops for it',
      ],
      [node.hash.pairs.length > 0, 'a template string cannot have a named argument'],
      [paramCount === 0, 'a concat with no arguments is not a template string'],
    ]
    return rules.find(([hit]) => hit)?.[1]
  }

  /**
   * The text of each param of a `concat` call that can be text in a template string, else
   * `null`. A string in double quotes can be text. The Handlebars lexer changes only `\"` to `"`
   * in a string, so the source text is the value with `\"` in place of each `"`.
   */
  private concatTexts(params: readonly ASTv1.Expression[], ranges: readonly Range[]) {
    return params.map((param, index) => {
      if (param.type !== 'StringLiteral') return null
      const raw = this.source.slice(ranges[index]!.start, ranges[index]!.end)
      if (!raw.startsWith('"') || raw !== `"${param.value.replace(/"/g, '\\"')}"`) return null
      return param.value === '' || param.value.endsWith('\\') ? null : param.value
    })
  }

  /** The spaces after "concat", between two params and before ")", for `planString`. */
  private concatSpaces(call: Call, params: readonly Range[]): string[] {
    return [
      this.source.slice(call.pathEnd, params[0]!.start),
      ...params.slice(1).map((param, index) => this.source.slice(params[index]!.end, param.start)),
      call.whole ? '' : this.source.slice(params.at(-1)!.end, call.closeStart),
    ]
  }

  /**
   * A `concat` call becomes a template string in each place, a full mustache in the text too:
   * `{{concat "a" b}}` becomes `` {{`a${b}`}} ``.
   */
  private considerConcat(
    node: ASTv1.SubExpression | ASTv1.MustacheStatement,
    range: Range,
    params: Range[],
  ): void {
    const reason = this.concatSkipReason(node, params.length)
    if (reason !== undefined) return this.skipAt(range, reason)
    const call = callOf('concat', node)
    const plan = planString(this.concatTexts(node.params, params), this.concatSpaces(call, params))
    if (!plan) {
      return this.skipAt(
        range,
        'the Veneer compiler does not give back the same text (spaces that a template string cannot keep)',
      )
    }
    this.calls.push({ ...call, params, string: plan })
  }

  private skipAt(range: Range, reason: string): void {
    const { line, column } = this.position(range.start)
    const call = this.source.slice(range.start, range.end)
    this.skipped.push({ offset: range.start, line, column, call, reason })
  }

  private emitAll(roots: Call[]): { code: string; padding: number[] } {
    const padding: number[] = []
    const code = this.emit({ start: 0, end: this.source.length }, roots, padding)
    return { code, padding: padding.sort((a, b) => a - b) }
  }

  /** The text of [start, end) of the source, with each accepted call in it as a literal. */
  private emit(range: Range, calls: readonly Call[], padding: number[]): string {
    const { start, end } = range
    let out = ''
    let at = start
    for (const call of calls) {
      if (call.start < start || call.end > end) continue
      out += this.source.slice(at, call.start)
      out += this.accepted.has(call)
        ? this.literal(call, padding)
        : this.emit(call, call.children, padding)
      at = call.end
    }
    return out + this.source.slice(at, end)
  }

  private literal(call: Call, padding: number[]): string {
    if (call.helper === 'concat') return this.templateString(call, padding)
    return call.helper === 'array' ? this.array(call, padding) : this.object(call, padding)
  }

  // `(concat "a" b)` becomes `` `a${b}` ``. The compiler gives `(concat ` and then each text
  // part (as a string in double quotes) and each value, with one space between two parts. The
  // other spaces go in the "${}" of a value (`planString`).
  private templateString(call: Call, padding: number[]): string {
    const plan = call.string!
    let body = ''
    call.params.forEach((param, index) => {
      const text = plan.texts[index]
      if (text === null || text === undefined) {
        const value = this.emit(param, call.children, padding)
        body += `\${${plan.lead[index]}${value}${plan.trail[index]}}`
      } else {
        body += text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
      }
    })
    const literal = `\`${body}\``
    if (!call.whole) return literal
    const s = this.source
    return (
      s.slice(call.start, call.pathStart) + literal + s.slice(call.params.at(-1)!.end, call.end)
    )
  }

  // `(array a b)` becomes `[a, b]`. The compiler adds a space after "(array" when no space is
  // after "[", so one space goes. Each other space stays. A comma goes after each item but the
  // last: the compiler removes it.
  private array(call: Call, padding: number[]): string {
    const s = this.source
    const items = call.params
    const last = items.at(-1)
    if (!last) return `[${s.slice(call.pathEnd, call.closeStart)}]`
    const lead = s.slice(call.pathEnd, items[0]!.start)
    let inner = lead === ' ' ? '' : lead
    items.forEach((item, index) => {
      if (index > 0) inner += `,${s.slice(items[index - 1]!.end, item.start)}`
      inner += this.emit(item, call.children, padding)
    })
    if (!call.whole) return `[${inner}${s.slice(last.end, call.closeStart)}]`
    // `{{array 1 2}}` becomes `{{[1, 2]}}`: the compiler gives back `{{array 1 2}}`.
    return `${s.slice(call.start, call.pathStart)}[${inner}]${s.slice(last.end, call.end)}`
  }

  // `(hash a=1 b=2)` becomes `{ a: 1, b: 2 }`. The compiler removes a space before "}" that is
  // on the same line, so the rewrite adds one.
  private object(call: Call, padding: number[]): string {
    const s = this.source
    const pairs = call.pairs
    const last = pairs.at(-1)
    if (!last) return `{${s.slice(call.pathEnd, call.closeStart)}}`
    let inner = s.slice(call.pathEnd, pairs[0]!.keyStart)
    pairs.forEach((pair, index) => {
      if (index > 0) inner += `,${s.slice(pairs[index - 1]!.value.end, pair.keyStart)}`
      inner += this.keyText(pair)
      inner += this.emit(pair.value, call.children, padding)
    })
    const tail = s.slice(last.value.end, call.closeStart)
    if (call.whole) return this.wholeObject(call, inner, tail, padding)
    return `{${inner}${tail === '' ? ' ' : tail}}`
  }

  /** "key=value" becomes "key: value". A newline around "=" stays. */
  private keyText(pair: Pair): string {
    const gap = this.source.slice(pair.keyEnd, pair.value.start)
    const equals = gap.indexOf('=')
    const after = gap.slice(equals + 1)
    return `${pair.key}${gap.slice(0, equals)}:${after === '' ? ' ' : after}`
  }

  /** The object of a full mustache. `inner` is the text of its pairs, `tail` the space after. */
  private wholeObject(call: Call, inner: string, tail: string, padding: number[]): string {
    const s = this.source
    // `{{hash a=1}}` becomes `{{ { a: 1 } }}`. "{{{" opens a triple-stash, so a space must come
    // after "{{". The compiler gives back `{{ hash a=1 }}`.
    const open = s.slice(call.start, call.pathStart)
    let out = open
    if (/^\{\{~?$/.test(open)) {
      out += ' '
      padding.push(call.pathStart)
    }
    if (tail === '' || tail.includes('\n')) {
      out += `{${inner}${tail === '' ? ' ' : tail}} `
      padding.push(call.closeStart)
    } else {
      out += `{${inner} }${tail}`
    }
    return out + s.slice(call.closeStart, call.end)
  }
}

/**
 * Plans a template string for a `concat` call: which params are text, and where the spaces of the
 * call go. `texts` has the text of each param that can be text (else `null`). `spaces` has the
 * spaces after "concat", between two params and before ")" (the last is "" for a full
 * mustache, as those spaces stay out of the template string). Gives `null` when no template
 * string gives back the same call.
 */
export function planString(
  texts: readonly (string | null)[],
  spaces: readonly string[],
): StringPlan | null {
  const kinds = firstKinds(texts)
  for (;;) {
    const layout = layoutSpaces(kinds, spaces)
    if (layout === null) return null
    if (layout.retry === null) return { texts: kinds, lead: layout.lead, trail: layout.trail }
    kinds[layout.retry] = null
  }
}

/** The text of each param that can stay text next to the other params, else `null`. */
function firstKinds(texts: readonly (string | null)[]): (string | null)[] {
  const count = texts.length
  // Two text parts in a row become one text: the second is a value, `${"b"}`.
  const kinds: (string | null)[] = [...texts]
  for (let index = 1; index < count; index += 1) {
    if (kinds[index] !== null && kinds[index - 1] !== null) kinds[index] = null
  }
  // With no "${}", the compiler gives a string, not a concat call.
  if (!kinds.includes(null)) kinds[count - 1] = null
  return kinds
}

/** The spaces in the "${}" of each value, or the param that must become a value. */
interface Layout {
  lead: string[]
  trail: string[]
  /** A text param that cannot keep its spaces: it must become a value. */
  retry: number | null
}

/** What the layout of the spaces of a call reads and writes. */
interface LayoutState extends Layout {
  kinds: readonly (string | null)[]
  spaces: readonly string[]
}

/** The result of the layout of the spaces between two params: a param to retry, or a stop. */
type Step = 'ok' | 'none' | number

/** The spaces before the param at `index`, between it and the param before it. */
function layoutBetween(state: LayoutState, index: number): Step {
  const { kinds, spaces, lead, trail } = state
  const between = spaces[index]!
  const before = index - 1
  const isValue = (position: number) => kinds[position] === null
  if (isValue(before) && isValue(index)) {
    const space = between.indexOf(' ')
    if (space === -1) return 'none'
    trail[before] = between.slice(0, space)
    lead[index] = between.slice(space + 1)
  } else if (isValue(index)) {
    if (!between.startsWith(' ')) return before
    lead[index] = between.slice(1)
  } else if (between.endsWith(' ')) {
    trail[before] = between.slice(0, -1)
  } else {
    return index
  }
  return 'ok'
}

/** The spaces before the first param. */
function layoutFirst({ kinds, spaces, lead }: LayoutState): Step {
  // The compiler writes one space after "concat".
  const first = spaces[0]!
  if (!first.startsWith(' ')) return 'none'
  lead[0] = first.slice(1)
  return lead[0] !== '' && kinds[0] !== null ? 0 : 'ok'
}

/** The spaces between the params. */
function layoutMiddle(state: LayoutState): Step {
  for (let index = 1; index < state.kinds.length; index += 1) {
    const step = layoutBetween(state, index)
    if (step !== 'ok') return step
  }
  return 'ok'
}

/** The spaces after the last param. */
function layoutLast({ kinds, spaces, trail }: LayoutState): Step {
  const last = kinds.length - 1
  const end = spaces[kinds.length]!
  if (end === '') return 'ok'
  if (kinds[last] !== null) return last
  trail[last] = end
  return 'ok'
}

/** The place of the spaces of a call, for these kinds of params. `null` for no place. */
function layoutSpaces(kinds: readonly (string | null)[], spaces: readonly string[]): Layout | null {
  const count = kinds.length
  const state: LayoutState = {
    kinds,
    spaces,
    lead: new Array<string>(count).fill(''),
    trail: new Array<string>(count).fill(''),
    retry: null,
  }
  for (const layout of [layoutFirst, layoutMiddle, layoutLast]) {
    const step = layout(state)
    if (step === 'none') return null
    if (step !== 'ok') return { ...state, retry: step }
  }
  return state
}

function parseTemplate(source: string): ASTv1.Template {
  try {
    return preprocess(source, { mode: 'codemod' })
  } catch (error) {
    throw new TemplateParseError(error instanceof Error ? error.message : String(error))
  }
}

/** The offset of the ")" or of the "}}" (or "~}}", or "}}}") that closes a call. */
function closeOf(node: ASTv1.SubExpression | ASTv1.MustacheStatement, end: number): number {
  if (node.type !== 'MustacheStatement') return end - 1
  return end - (node.strip.close ? 3 : 2) - (node.trusting ? 1 : 0)
}

/** The offsets of a call of a helper, with no param and no pair. */
function callOf(helper: Kind, node: ASTv1.SubExpression | ASTv1.MustacheStatement): Call {
  const { start, end } = span(node)
  const path = span(node.path)
  return {
    helper,
    whole: node.type === 'MustacheStatement',
    start,
    end,
    pathStart: path.start,
    pathEnd: path.end,
    closeStart: closeOf(node, end),
    params: [],
    pairs: [],
    children: [],
  }
}

function span(node: { loc: ASTv1.Node['loc'] }): Range {
  const start = node.loc.getStart().offset
  const end = node.loc.getEnd().offset
  if (start === null || end === null) throw new TemplateParseError('A node has no location.')
  return { start, end }
}

function blockChildren(node: ASTv1.BlockStatement): ASTv1.Node[] {
  const children = [node.path, ...node.params, node.hash, node.program]
  return node.inverse ? [...children, node.inverse] : children
}

/** The children of a node of a statement, or `null` for another kind of node. */
function statementChildren(node: ASTv1.Node): ASTv1.Node[] | null {
  switch (node.type) {
    case 'Template':
    case 'Block':
      return node.body
    case 'MustacheStatement':
    case 'SubExpression':
    case 'ElementModifierStatement':
      return [node.path, ...node.params, node.hash]
    case 'BlockStatement':
      return blockChildren(node)
    default:
      return null
  }
}

/** The children of a node, in the order of the source. */
function childrenOf(node: ASTv1.Node): ASTv1.Node[] {
  const children = statementChildren(node)
  if (children !== null) return children
  switch (node.type) {
    case 'ElementNode':
      return [...node.attributes, ...node.modifiers, ...node.comments, ...node.children]
    case 'AttrNode':
      return [node.value]
    case 'ConcatStatement':
      return node.parts
    case 'Hash':
      return node.pairs
    case 'HashPair':
      return [node.value]
    default:
      return []
  }
}

/** Puts each call in the call that contains it. Gives the calls that no call contains. */
function nest(calls: readonly Call[]): Call[] {
  const roots: Call[] = []
  const stack: Call[] = []
  for (const call of [...calls].sort((a, b) => a.start - b.start || b.end - a.end)) {
    while (stack.length > 0 && stack.at(-1)!.end <= call.start) stack.pop()
    const parent = stack.at(-1)
    if (parent) parent.children.push(call)
    else roots.push(call)
    stack.push(call)
  }
  return roots
}

/** The text with a space at each offset. */
export function insertSpaces(text: string, offsets: readonly number[]): string {
  let result = ''
  let at = 0
  for (const offset of [...offsets].sort((a, b) => a - b)) {
    result += `${text.slice(at, offset)} `
    at = offset
  }
  return result + text.slice(at)
}

/** Gives the line and the column (from 1, in UTF-16 code units) of an offset. */
export function locator(source: string): (offset: number) => { line: number; column: number } {
  const starts = [0]
  for (let i = source.indexOf('\n'); i !== -1; i = source.indexOf('\n', i + 1)) starts.push(i + 1)
  return offset => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (starts[middle]! <= offset) low = middle
      else high = middle - 1
    }
    return { line: low + 1, column: offset - starts[low]! + 1 }
  }
}
