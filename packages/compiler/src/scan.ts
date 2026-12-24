// The scanner finds the array literals, the object literals, the template strings and the private
// names (`this.#name`) in Ember template text, and gives the edits that change them to `(array)`,
// `(hash)`, `(concat)` and a call of an accessor function. The token rules follow the Handlebars
// lexer that ember-source 7.4.2 uses, in
// node_modules/ember-source/dist/dev/packages/shared-chunks/compiler-BHFFl-fv.js ("rules:" and
// "performAction" of the lexer):
// https://github.com/handlebars-lang/handlebars-parser/blob/master/src/handlebars.l
//
// An edit never adds or removes a newline, and the text of an edit has no newline, so each line
// of the result is the same line of the source.

/**
 * The kind of a literal: an array (it becomes `(array)`), an object (it becomes `(hash)`), a
 * template string (it becomes `(concat)`, or a string when it has no `${}`) or a path with a
 * private name (`this.#name` becomes a call of the accessor function of the name).
 */
export type LiteralKind = 'array' | 'hash' | 'template' | 'private'

/** A helper that the rewrite calls. */
export type HelperName = 'array' | 'hash' | 'concat' | 'get'

/** The private names that a template in a class body can read. */
export interface PrivateScope {
  /** True when the class, or a class around it, declares the private name (with no "#"). */
  has(name: string): boolean
  /** The name of the accessor function of a private name, `(o) => o.#name`, in the module. */
  accessor(name: string): string
}

/** A change to the source: the text at [start, end) becomes `text`. */
export interface Edit {
  start: number
  end: number
  text: string
}

/** A place in a source. Lines and columns start at 1. A column counts UTF-16 code units. */
export interface Position {
  line: number
  column: number
}

/**
 * A literal that is not in a different literal, at the offset of its "[", "{", "`" or "(". A hash
 * literal that is the full mustache (`{{key=value}}`) is at the offset of its "{{".
 */
export interface FoundLiteral {
  kind: LiteralKind
  offset: number
}

/** The text of a literal in the source: [start, end). A literal in a literal has a span too. */
export interface Span {
  kind: LiteralKind
  start: number
  end: number
}

/** A literal that the rewrite cannot change to a helper call. */
export class LiteralError extends SyntaxError {
  override name = 'LiteralError'
  /** The problem, with no position. */
  readonly reason: string
  readonly line: number
  readonly column: number
  readonly filename: string | undefined

  constructor(reason: string, position: Position, filename?: string) {
    const where = `line ${position.line}, column ${position.column}`
    super(`${reason} (${filename ? `${filename}, ${where}` : where})`)
    this.reason = reason
    this.line = position.line
    this.column = position.column
    this.filename = filename
  }
}

/** Gives the line and the column of an offset in `source`. */
export function locator(source: string): (offset: number) => Position {
  const starts = [0]
  for (let i = source.indexOf('\n'); i !== -1; i = source.indexOf('\n', i + 1)) starts.push(i + 1)
  return offset => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (starts[middle]! <= offset) {
        low = middle
      } else {
        high = middle - 1
      }
    }
    return { line: low + 1, column: offset - starts[low]! + 1 }
  }
}

const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char)
// A character of a hash key: a character of a Handlebars ID, but not ":". The ID rule of the
// lexer is /[^\s!"#%-,\.\/;->@\[-\^`\{-~]+/.
const KEY_CHAR = /[^\s!"#%&'()*+,./:;<=>@[\\\]^`{|}~]/
// A character of a Handlebars ID: the ID rule of the lexer, with ":".
const ID_CHAR = /[^\s!"#%&'()*+,./;<=>@[\\\]^`{|}~]/
// A character that ends a path, a number or a keyword in a literal. A backtick is not a character
// of a Handlebars ID, so it starts a template string.
const VALUE_END = /[\s,[\]{}()"'=|~:`]/
// A character that ends a path, a number or a keyword in a mustache or a sub-expression.
const WORD_END = /[\s()[\]{}"'=|~`]/
// The first character of a part of a sub-expression that is not a name, a number or a keyword.
const NOT_A_NAME = /[()[{`"']/
// After ".", "/" or "@", a "[" starts an escaped path segment (`this.[foo bar]`), not an array.
const isSegmentPrefix = (char: string | undefined) => char === '.' || char === '/' || char === '@'
// The first character of a block (`#`, `^`, `/`), a partial (`>`), an unescaped mustache (`&`) or
// a decorator (`*`). The lexer reads it as a token of its own.
const SIGIL = /^[#^/>&*]/

// A character that cannot start an item of an array.
const ARRAY_STRAY = /^[=:|~]$/

// The start of a tag with a private name: `<this.#Child` or `</this.#Child`.
const TAG_PATH = /<\/?[\w$@.:-]*\.#/y

const OUTSIDE_CLASS = 'A private name is only in the <template> of a class body.'
const CALLEE =
  'A private name cannot be the name of a helper, a component, a modifier or a block. Give the value a local name first: {{#let this.#name as |name|}}.'

/** The edits of the "(" and the ")" of a helper call. */
interface Call {
  open: Edit
  close: Edit
}

interface Literal {
  end: number
  /** The helper call, or undefined for a template string that becomes a string. */
  call: Call | undefined
}

/** A mustache: the offset of its "{{", the offset of its body, and true for a triple-stash. */
interface Mustache {
  open: number
  start: number
  triple: boolean
}

/** A part of a mustache: its end, its helper call (a literal only) and its private "#" or -1. */
interface Part extends Literal {
  head: number
}

/** A step of a path with a private name: a private name (`name`) or path segments (`path`). */
interface Step {
  start: number
  end: number
  name?: string
  path?: string
}

/** The key of an object pair: the offsets of the key, of its end and of its ":". */
interface Pair {
  key: string
  keyStart: number
  keyEnd: number
  colon: number
}

/** The items of an array or an object while the scanner reads it. */
interface Items {
  /** The edit of the opening bracket. */
  readonly open: Edit
  /** The cursor. */
  at: number
  count: number
  /** The offset of the comma before the cursor, or -1. */
  comma: number
  /** The end of the last item: the separator before the next item starts here. */
  previousEnd: number
  /** The end of the last item or comma: the spaces before the closing bracket start here. */
  last: number
}

/** The pairs of an object, with the keys that it has. */
interface Pairs extends Items {
  readonly keys: Set<string>
  previousKey: string
}

/** The text parts of a template string, in the order of the source. */
interface TemplateParts {
  /** For each text part: true when it has text. */
  filled: boolean[]
  /** The edits after a text part ("${" or the closing backtick). */
  after: Edit[]
  /** The edits before a text part ("}"). */
  before: Edit[]
}

const isQuote = (char: string | undefined) => char === '"' || char === "'"

/** True when `char` starts an array, an object or a template string. */
const isLiteralStart = (char: string | undefined) => char !== undefined && '[{`'.includes(char)

/** The text after the value of a step: ")" for a private name, else the path as a `get` key. */
const stepEnd = (step: Step): string => (step.name !== undefined ? ')' : ` "${step.path!}")`)

const strayMessage = (char: string): string =>
  `Unexpected "${char}". An array item is a value. For a named value, use an object: { name: value }.`

const duplicateMessage = (key: string): string =>
  `The key "${key}" occurs two times in this object.`

/** Removes the "(" and the ")" of a literal that is the whole mustache: `{{array 1 2}}`. */
const unwrap = (call: Call | undefined): void => {
  if (call) {
    call.open.text = call.open.text.slice(1)
    call.close.text = call.close.text.slice(0, -1)
  }
}

const plain = (end: number): Part => ({ end, call: undefined, head: -1 })

/** True when a template string text ends at `at`: a closing backtick or a "${". */
const isTemplateDelimiter = (s: string, at: number) =>
  s[at] === '`' || (s[at] === '$' && s[at + 1] === '{')

export class Scanner {
  readonly edits: Edit[] = []
  /** The literals that are not in a different literal. */
  readonly literals: FoundLiteral[] = []
  /** Each literal, in the order of its end. */
  readonly spans: Span[] = []
  /** The helpers that the literals of all the templates need. */
  readonly used = new Set<HelperName>()
  private inTemplate = new Set<HelperName>()
  private depth = 0
  /**
   * A `"` string of this template that a later quote changes: a string with no closing quote,
   * or a string that ends in `\"` only because no quote comes after it. A template string adds
   * quotes, so it cannot come after such a string.
   */
  private quote: { offset: number; reason: string } | undefined
  private scope: PrivateScope | null = null
  private position: ((offset: number) => Position) | undefined
  private readonly source: string
  private readonly filename: string | undefined

  constructor(source: string, filename?: string) {
    this.source = source
    this.filename = filename
  }

  fail(offset: number, reason: string): never {
    this.position ??= locator(this.source)
    throw new LiteralError(reason, this.position(offset), this.filename)
  }

  /**
   * Finds the literals in the template text at [start, end) of the source. `scope` gives the
   * private names of the class body of the template, or null for a template that is not in a
   * class body.
   */
  template(start: number, end: number, scope: PrivateScope | null = null): void {
    const s = this.source
    this.inTemplate = new Set()
    this.quote = undefined
    this.scope = scope
    const text: [number, number][] = []
    let at = start
    for (;;) {
      const open = s.indexOf('{{', at)
      if (open === -1 || open + 2 > end) {
        break
      }
      // "\{{" is an escaped mustache, so it is text. "\\{{" is a backslash and a mustache.
      if (this.isEscaped(open, start)) {
        at = open + 2
        continue
      }
      text.push([at, open])
      at = this.mustache(open, end)
    }
    text.push([at, end])
    this.checkTags(text)
    this.checkBlockParams(start, end)
  }

  /** True when a backslash escapes the "{{" at `open`: "\\{{" is a backslash and a mustache. */
  private isEscaped(open: number, start: number): boolean {
    const s = this.source
    return open > start && s[open - 1] === '\\' && !(open - 1 > start && s[open - 2] === '\\')
  }

  /**
   * A private name cannot be the tag of a component (`<this.#Child />`): the tag is not in a
   * mustache, and Glimmer reads it as a path. The check skips the HTML comments.
   */
  private checkTags(text: readonly [number, number][]): void {
    let comment = false
    for (const [start, end] of text) comment = this.tagsIn(start, end, comment)
  }

  /** Checks the tags in the text at [start, end), and tells if an HTML comment is open after it. */
  private tagsIn(start: number, end: number, inComment: boolean): boolean {
    const s = this.source
    let comment = inComment
    let at = start
    while (at < end) {
      if (comment) {
        const close = this.indexIn('-->', at, end)
        if (close === -1) {
          break
        }
        comment = false
        at = close + 3
        continue
      }
      const open = this.indexIn('<', at, end)
      if (open === -1) {
        break
      }
      if (s.startsWith('<!--', open)) {
        comment = true
        at = open + 4
        continue
      }
      this.checkTagAt(open, end)
      at = open + 1
    }
    return comment
  }

  /** Fails when the tag at `open` has a private name: `<this.#Child`. */
  private checkTagAt(open: number, end: number): void {
    TAG_PATH.lastIndex = open
    if (TAG_PATH.test(this.source) && TAG_PATH.lastIndex <= end) {
      this.fail(TAG_PATH.lastIndex - 1, CALLEE)
    }
  }

  /** The offset of `token` at or after `at` and before `end`, or -1. */
  private indexIn(token: string, at: number, end: number): number {
    const found = this.source.indexOf(token, at)
    return found >= end ? -1 : found
  }

  private edit(start: number, end: number, text: string): Edit {
    const edit = { start, end, text }
    this.edits.push(edit)
    return edit
  }

  /** Reads the mustache at `open` and gives the offset after it. */
  private mustache(open: number, end: number): number {
    const s = this.source
    let at = open + 2
    // "{{{{" opens a raw block. Its text stays as it is, up to "{{{{/name}}}}".
    if (s.startsWith('{{', at)) {
      return this.rawBlockEnd(at, end)
    }
    if (s[at] === '~') {
      at += 1
    }
    // "{{!-- --}}" can contain "}}". The "--" of "{{!--" can also be the "--" of "--}}".
    if (s.startsWith('!--', at)) {
      return this.after(/--~?\}\}/g, at + 1, end)
    }
    if (s[at] === '!') {
      return this.after(/\}\}/g, at + 1, end)
    }
    // "{{{" (and "{{~{") opens one triple-stash mustache, not a mustache and an object.
    const triple = s[at] === '{'
    return this.body({ open, start: triple ? at + 1 : at, triple }, end)
  }

  /** The offset after the raw block whose text starts at `at`: up to "{{{{/name}}}}". */
  private rawBlockEnd(at: number, end: number): number {
    const close = this.source.indexOf('{{{{/', at)
    const after = close === -1 ? -1 : this.source.indexOf('}}}}', close)
    return after === -1 ? end : Math.min(after + 4, end)
  }

  private after(pattern: RegExp, from: number, end: number): number {
    pattern.lastIndex = from
    const match = pattern.exec(this.source)
    return match ? Math.min(match.index + match[0].length, end) : end
  }

  /** The length of the mustache close at `at`, or 0. */
  private closeAt(at: number, triple: boolean): number {
    const s = this.source
    if (triple) {
      if (s.startsWith('}}}', at)) {
        return 3
      }
      return s.startsWith('}~}}', at) ? 4 : 0
    }
    if (s.startsWith('}}', at)) {
      return 2
    }
    return s.startsWith('~}}', at) ? 3 : 0
  }

  /** Reads the body of a mustache and gives the offset after the mustache. */
  private body(mustache: Mustache, end: number): number {
    const key = this.bodyHash(mustache, end)
    let at = this.skipSpace(mustache.start, end)
    let parts = 0
    // The part before `at`. Its head is the "#" of a private name that is the first part, or -1.
    let part = plain(at)
    while (at < end) {
      const close = this.closeAt(at, mustache.triple)
      if (close > 0) {
        this.bodyEnd(mustache, key, at + close)
        // A literal that is the whole mustache is the helper call itself: `{{array 1 2}}`.
        if (parts === 1) {
          unwrap(part.call)
        }
        return at + close
      }
      // A private name with arguments after it is the name of a helper or a component.
      if (part.head !== -1) {
        this.fail(part.head, CALLEE)
      }
      parts += 1
      part = this.bodyPart(at, end, parts === 1)
      at = this.skipSpace(part.end, end)
    }
    if (key !== -1) {
      this.depth -= 1
    }
    return end
  }

  /** Ends the hash literal of a mustache, when `key` is not -1. */
  private bodyEnd({ open }: Mustache, key: number, end: number): void {
    if (key !== -1) {
      this.leave('hash', open, end)
    }
  }

  /**
   * Starts the hash literal of a mustache, `{{key=value}}` (rule 22 of the Handlebars grammar),
   * and gives the offset of its key, or -1. The grammar has no hash literal in a triple-stash.
   */
  private bodyHash({ open, start, triple }: Mustache, end: number): number {
    const key = triple ? -1 : this.hashLiteralKey(start, end, true)
    if (key !== -1) {
      this.hashLiteral(open, key)
    }
    return key
  }

  /** Reads the part of a mustache at `at`. `first` is true for the first part. */
  private bodyPart(at: number, end: number, first: boolean): Part {
    const s = this.source
    const char = s[at]!
    if (isQuote(char)) {
      return plain(this.bodyString(at, end))
    }
    if (char === '[' && isSegmentPrefix(s[at - 1])) {
      return plain(this.bodySegment(at, end))
    }
    if (isLiteralStart(char)) {
      return { ...this.literal(char, at, end), head: -1 }
    }
    return char === '(' ? plain(this.subExpression(at, end)) : this.bodyWord(at, end, first)
  }

  /** Reads the path, the number or the keyword at `at` in a mustache. */
  private bodyWord(at: number, end: number, first: boolean): Part {
    const after = this.word(at, end)
    const name = this.privatePath(at, after)
    return { end: after, call: undefined, head: first ? name : -1 }
  }

  /** The end of the path segment in brackets at `at` in a mustache, or `at + 1` with no "]". */
  private bodySegment(at: number, end: number): number {
    const after = this.segmentEnd(at, end)
    return after === -1 ? at + 1 : after
  }

  /** The end of the string at `at` in a mustache. A string with no end is an error for Glimmer. */
  private bodyString(at: number, end: number): number {
    const after = this.stringEnd(at, end)
    if (after === -1 && this.source[at] === '"') {
      this.quote ??= { offset: at, reason: 'This string has no closing quote.' }
    }
    return after === -1 ? at + 1 : after
  }

  /** Reads the array, the object or the template string that starts with `char` at `at`. */
  private literal(char: string, at: number, end: number): Literal {
    if (char === '[') {
      return this.array(at, end)
    }
    return char === '{' ? this.object(at, end) : this.templateString(at, end)
  }

  /**
   * Reads a path, a number or a keyword at `start` in a mustache or a sub-expression, and gives
   * the offset after it. It reads one character when no word starts at `start`.
   */
  private word(start: number, end: number): number {
    const s = this.source
    let at = start
    while (at < end) {
      if (this.segmentStarts(at, start)) {
        const after = this.segmentEnd(at, end)
        if (after === -1) {
          break
        }
        at = after
      } else if (WORD_END.test(s[at]!)) {
        break
      } else {
        at += 1
      }
    }
    return at === start ? start + 1 : at
  }

  /**
   * Rewrites the path at [start, end) when it has a private name (`this.#name`), and gives the
   * offset of the "#" of the first private name, or -1. Each private name becomes a call of its
   * accessor function, and the path segments after a private name become a `get`:
   * `this.#user.name` becomes `(get (accessor this) "name")`. The parser of ember-source 7.4.2
   * reads ".#" as a separator of its own (PRIVATE_SEP, rule 29 of the lexer).
   */
  private privatePath(start: number, end: number): number {
    const first = this.firstPrivate(start, end)
    if (first === -1) {
      return -1
    }
    if (first === start) {
      this.fail(first, 'Expected a path before ".#".')
    }
    const steps = this.privateSteps(first, end)
    const scope = this.scope
    if (!scope) {
      this.fail(first + 1, OUTSIDE_CLASS)
    }
    if (SIGIL.test(this.source.slice(start, first))) {
      this.fail(first + 1, CALLEE)
    }
    const calls = steps.map(step => this.stepCall(scope, step))
    this.enter('private', start)
    this.edit(start, start, calls.reverse().join(''))
    for (const step of steps) {
      this.edit(step.start, step.end, stepEnd(step))
    }
    this.leave('private', start, end)
    return first + 1
  }

  /** The offset of the first ".#" of the path at [start, end), or -1. */
  private firstPrivate(start: number, end: number): number {
    const s = this.source
    for (let at = start; at < end;) {
      if (this.segmentStarts(at, start)) {
        at = this.segmentEnd(at, end)
        if (at === -1) {
          return -1
        }
      } else if (s[at] === '.' && s[at + 1] === '#') {
        return at
      } else {
        at += 1
      }
    }
    return -1
  }

  /** The steps after the first part of the path: a private name, or path segments. */
  private privateSteps(first: number, end: number): Step[] {
    const s = this.source
    const steps: Step[] = []
    let at = first
    while (at < end) {
      if (s[at] !== '.') {
        this.fail(at, `Unexpected "${s[at]!}" in a path with a private name.`)
      }
      if (s[at + 1] === '#') {
        const name = this.idEnd(at + 2, end)
        if (name === at + 2) {
          this.fail(at + 1, 'Expected a name after ".#".')
        }
        steps.push({ start: at, end: name, name: s.slice(at + 2, name) })
        at = name
        continue
      }
      const segments = at
      at = this.pathSegments(at, end)
      steps.push({ start: segments, end: at, path: s.slice(segments + 1, at) })
    }
    return steps
  }

  /** The end of the path segments (".a.b") at `at`, up to a ".#". */
  private pathSegments(from: number, end: number): number {
    const s = this.source
    let at = from
    while (at < end && s[at] === '.' && s[at + 1] !== '#') {
      if (s[at + 1] === '[') {
        this.fail(
          at + 1,
          'A segment in brackets cannot come after a private name. Use get: (get this.#name "a b").',
        )
      }
      const segment = this.idEnd(at + 1, end)
      if (segment === at + 1) {
        this.fail(at, 'Expected a name after ".".')
      }
      at = segment
    }
    return at
  }

  /** The text before the value of a step: the call of an accessor, or of `get`. */
  private stepCall(scope: PrivateScope, step: Step): string {
    if (step.name === undefined) {
      this.need('get')
      return '(get '
    }
    if (!scope.has(step.name)) {
      this.fail(step.start + 1, `The class has no private name "#${step.name}".`)
    }
    return `(${scope.accessor(step.name)} `
  }

  /** The end of the Handlebars ID at `at`, or `at` when no ID is there. */
  private idEnd(at: number, end: number): number {
    while (at < end && ID_CHAR.test(this.source[at]!)) at += 1
    return at
  }

  /**
   * The offset of the key when a hash literal starts at `at`, else -1. `at` is after the "(" of a
   * sub-expression, or after the "{{" of a mustache. A hash literal starts with an ID and "="
   * (the rules `hash` and `hashSegment` of the grammar), with optional spaces between them.
   */
  private hashLiteralKey(at: number, end: number, mustache: boolean): number {
    const s = this.source
    const key = this.skipSpace(at, end)
    const after = this.idEnd(key, end)
    if (after === key || s[this.skipSpace(after, end)] !== '=') {
      return -1
    }
    const text = s.slice(key, after)
    // The lexer reads "{{else" as one token (the rules /\{\{(~)?\s*else\b/), not as an ID.
    if (mustache && /^else\b/.test(text)) {
      return -1
    }
    // The lexer tries the rules in order. Before a space, the rules of `true`, `false`,
    // `undefined`, `null` and the numbers come before the ID rule: `true = 1` is not a key.
    if (s[after] !== '=' && /^(?:true|false|undefined|null|-?[0-9]+)$/.test(text)) {
      return -1
    }
    return key
  }

  /** Starts the hash literal at `start` ("(" or "{{"): "hash " goes before its first key. */
  private hashLiteral(start: number, key: number): void {
    this.need('hash')
    this.enter('hash', start)
    this.edit(key, key, 'hash ')
  }

  /** Ends the literal at [start, end). */
  private leave(kind: LiteralKind, start: number, end: number): void {
    this.depth -= 1
    this.spans.push({ kind, start, end })
  }

  /**
   * The end of a token that the lexer reads with a rule such as /"(\\["]|[^"])*"/, or -1. The
   * rule matches the longest text: `\"` is an escape when a closing quote comes after it, and
   * the closing quote when no quote comes after it.
   */
  private closingEnd(at: number, end: number, closing: string): number {
    const s = this.source
    let escaped = -1
    for (let i = at + 1; i < end; i += 1) {
      if (s[i] !== closing) {
        continue
      }
      if (s[i - 1] !== '\\') {
        return i + 1
      }
      escaped = i + 1
    }
    return escaped
  }

  private stringEnd(at: number, end: number): number {
    const s = this.source
    const after = this.closingEnd(at, end, s[at]!)
    if (after !== -1 && s[at] === '"' && s[after - 2] === '\\' && after - 2 > at) {
      this.quote ??= {
        offset: at,
        reason:
          'This string ends in a backslash. A template string after it adds quotes, and then Glimmer reads the backslash and the closing quote as an escaped quote.',
      }
    }
    return after
  }

  /** True when a "[" at `at`, after `start`, starts an escaped path segment: `this.[a b]`. */
  private segmentStarts(at: number, start: number): boolean {
    return this.source[at] === '[' && at > start && isSegmentPrefix(this.source[at - 1])
  }

  private segmentEnd(at: number, end: number): number {
    return this.closingEnd(at, end, ']')
  }

  private skipSpace(at: number, end: number): number {
    while (at < end && isSpace(this.source[at])) at += 1
    return at
  }

  private need(helper: HelperName): void {
    this.used.add(helper)
    this.inTemplate.add(helper)
  }

  private enter(kind: LiteralKind, offset: number): void {
    if (this.depth === 0) {
      this.literals.push({ kind, offset })
    }
    this.depth += 1
  }

  /** Separates an item from the item (or the "(array") before it, if no space is between them. */
  private separate(previousEnd: number, at: number): void {
    if (!/\s/.test(this.source.slice(previousEnd, at))) {
      this.edit(at, at, ' ')
    }
  }

  /** Removes a comma. A comma must come after a value, and only one comma. */
  private comma(at: number, items: number, comma: number): number {
    if (items === 0) {
      this.fail(at, 'A comma must come after a value.')
    }
    if (comma !== -1) {
      this.fail(at, 'Two commas give an empty item. Remove one comma.')
    }
    this.edit(at, at + 1, '')
    return at
  }

  /** Starts the array or the object at `start`: its bracket becomes `(array` or `(hash`. */
  private open(kind: 'array' | 'hash', start: number): Items {
    this.need(kind)
    this.enter(kind, start)
    const open = this.edit(start, start + 1, `(${kind}`)
    const at = start + 1
    return { open, at, count: 0, comma: -1, previousEnd: at, last: at }
  }

  /** Reads the comma at the cursor of `items`. */
  private skipComma(items: Items): void {
    items.comma = this.comma(items.at, items.count, items.comma)
    items.at += 1
    items.last = items.at
  }

  /** Moves the cursor of `items` after an item that ends at `end`. */
  private itemEnds(items: Items, end: number): void {
    items.at = end
    items.count += 1
    items.comma = -1
    items.previousEnd = end
    items.last = end
  }

  /** Changes the closing "]" or "}" at the cursor to ")". The spaces before it go, with no newline. */
  private close(kind: LiteralKind, { open, last, at }: Items): Literal {
    const start = this.source.slice(last, at).includes('\n') ? at : last
    const close = this.edit(start, at + 1, ')')
    this.leave(kind, open.start, at + 1)
    return { end: at + 1, call: { open, close } }
  }

  /** True when the literal that starts at `start` has no end: the text ends, or `wrong` comes. */
  private endsEarly(at: number, end: number, wrong: string): boolean {
    const char = this.source[at]
    return at >= end || char === wrong || char === ')'
  }

  private array(start: number, end: number): Literal {
    const items = this.open('array', start)
    // The value is read here: a helper between would add a stack frame to each level.
    while (this.nextItem(start, items, end)) this.itemEnds(items, this.value(items.at, end))
    return this.close('array', items)
  }

  /** Moves the cursor to the next item of the array at `start`, or to its "]": then it is false. */
  private nextItem(start: number, items: Items, end: number): boolean {
    const s = this.source
    for (;;) {
      items.at = this.skipSpace(items.at, end)
      if (this.endsEarly(items.at, end, '}')) {
        this.fail(start, 'This array has no "]".')
      }
      if (s[items.at] === ']') {
        return false
      }
      if (s[items.at] !== ',') {
        break
      }
      this.skipComma(items)
    }
    this.checkItem(items.at)
    this.separate(items.previousEnd, items.at)
    return true
  }

  /** Fails for a spread, and for a character that cannot start an item of an array. */
  private checkItem(at: number): void {
    const s = this.source
    if (s.startsWith('...', at)) {
      this.fail(at, 'A spread ("...") is not supported in a literal.')
    }
    if (ARRAY_STRAY.test(s.charAt(at))) {
      this.fail(at, strayMessage(s.charAt(at)))
    }
  }

  private object(start: number, end: number): Literal {
    const items: Pairs = { ...this.open('hash', start), keys: new Set(), previousKey: '' }
    // The value is read here: a helper between would add a stack frame to each level.
    while (this.nextPair(start, items, end)) this.itemEnds(items, this.value(items.at, end))
    return this.close('hash', items)
  }

  /**
   * Reads the key of the next pair of the object at `start`, and moves the cursor to its value. It
   * is false at the "}" of the object.
   */
  private nextPair(start: number, items: Pairs, end: number): boolean {
    const s = this.source
    for (;;) {
      items.at = this.skipSpace(items.at, end)
      if (this.endsEarly(items.at, end, ']')) {
        this.fail(start, 'This object has no "}".')
      }
      if (s[items.at] === '}') {
        return false
      }
      if (s[items.at] !== ',') {
        break
      }
      this.skipComma(items)
    }
    const noComma = items.count > 0 && items.comma === -1
    const pair = this.pairKey(items.at, end, noComma ? items.previousKey : undefined)
    this.addKey(items.keys, pair)
    this.separate(items.previousEnd, pair.keyStart)
    items.at = this.pairValueStart(start, pair, end)
    this.pairEdits(pair, items.at)
    items.previousKey = pair.key
    return true
  }

  /** Adds the key of `pair` to the keys of the object. A key that is already there is an error. */
  private addKey(keys: Set<string>, pair: Pair): void {
    if (keys.has(pair.key)) {
      this.fail(pair.keyStart, duplicateMessage(pair.key))
    }
    keys.add(pair.key)
  }

  /** Fails: a value in an object is followed by something that is not "," or "}". */
  private helperCallError(offset: number, previousKey: string): never {
    return this.fail(
      offset,
      `Expected "," or "}" after the value of "${previousKey}". Put a helper call in parentheses: (helper arg).`,
    )
  }

  /**
   * Reads the key of an object pair at `at`, and the ":" after it. `after` is the key of the
   * pair before it when no comma comes between them, else undefined.
   */
  private pairKey(at: number, end: number, after: string | undefined): Pair {
    const s = this.source
    this.checkKeyStart(at, end, after)
    let keyEnd = at
    while (keyEnd < end && KEY_CHAR.test(s[keyEnd]!)) keyEnd += 1
    if (keyEnd === at) {
      this.missingKey(keyEnd, after)
    }
    const colon = this.skipSpace(keyEnd, end)
    const pair = { key: s.slice(at, keyEnd), keyStart: at, keyEnd, colon }
    if (s[colon] !== ':') {
      this.missingColon(pair, after)
    }
    return pair
  }

  /** Fails for a key in quotes, a spread and a computed key. */
  private checkKeyStart(at: number, end: number, after: string | undefined): void {
    const s = this.source
    if (isQuote(s[at])) {
      this.quotedKey(at, end, after)
    }
    if (s.startsWith('...', at)) {
      this.fail(at, 'A spread ("...") is not supported in a literal.')
    }
    if (s[at] === '[') {
      this.fail(at, 'A computed key is not supported. A key must be a name.')
    }
  }

  /** Fails: a key in quotes, or a helper call after a value. */
  private quotedKey(at: number, end: number, previous: string | undefined): never {
    const after = this.stringEnd(at, end)
    if (previous !== undefined && this.notKey(after, end)) {
      this.helperCallError(at, previous)
    }
    return this.fail(
      at,
      'A key in quotes is not supported. Write the key with no quotes: name: value.',
    )
  }

  /** True when no key follows the string that ends at `after`: no ":" comes after it. */
  private notKey(after: number, end: number): boolean {
    return after === -1 || this.source[this.skipSpace(after, end)] !== ':'
  }

  /** Fails: no key at `at`. */
  private missingKey(at: number, previous: string | undefined): never {
    if (previous !== undefined) {
      this.helperCallError(at, previous)
    }
    return this.fail(at, `Expected a key. A key is a name, for example "title".`)
  }

  /** Fails: the key of `pair` has no ":" after it. */
  private missingColon(pair: Pair, previous: string | undefined): never {
    const { key, keyStart, colon } = pair
    if (previous !== undefined) {
      this.helperCallError(keyStart, previous)
    }
    if (this.source[colon] === '=') {
      this.fail(colon, 'Use ":" between a key and its value.')
    }
    return this.fail(keyStart, `The key "${key}" has no value. Write "${key}: value".`)
  }

  /** The offset of the value of a pair: it fails when the pair has no value. */
  private pairValueStart(start: number, pair: Pair, end: number): number {
    const s = this.source
    const valueStart = this.skipSpace(pair.colon + 1, end)
    if (valueStart >= end) {
      this.fail(start, 'This object has no "}".')
    }
    if (s[valueStart] === ',' || s[valueStart] === '}') {
      this.fail(pair.keyStart, `The key "${pair.key}" has no value. Write "${pair.key}: value".`)
    }
    return valueStart
  }

  /**
   * "key: value" becomes "key=value". A newline around the ":" stays, as Handlebars accepts
   * spaces around "=".
   */
  private pairEdits(pair: Pair, valueStart: number): void {
    const s = this.source
    const { keyEnd, colon } = pair
    if (colon > keyEnd && !s.slice(keyEnd, colon).includes('\n')) {
      this.edit(keyEnd, colon, '')
    }
    this.edit(colon, colon + 1, '=')
    const gap = s.slice(colon + 1, valueStart)
    if (gap.length > 0 && !gap.includes('\n')) {
      this.edit(colon + 1, valueStart, '')
    }
  }

  /** Reads one value of a literal at `start` and gives the offset after it. */
  private value(start: number, end: number): number {
    const char = this.source[start]
    // Each call here goes direct to the reader: a helper between would add a stack frame to each
    // level of nesting.
    if (char === '[') {
      return this.array(start, end).end
    }
    if (char === '{') {
      return this.object(start, end).end
    }
    if (char === '`') {
      return this.templateString(start, end).end
    }
    if (char === '(') {
      return this.subExpression(start, end)
    }
    return this.plainValue(start, end)
  }

  /** Reads a string, a path, a number or a keyword at `start`: a value with no nesting. */
  private plainValue(start: number, end: number): number {
    const char = this.source[start]
    if (isQuote(char)) {
      return this.quoted(start, end)
    }
    if (this.source.startsWith('...', start)) {
      this.fail(start, 'A spread ("...") is not supported in a literal.')
    }
    // A path, a number or a keyword: `@post.title`, `this.[a b]`, `-1`, `true`.
    const at = this.valuePath(start, end)
    if (at === start) {
      this.fail(start, `Unexpected "${char ?? ''}". Expected a value.`)
    }
    this.privatePath(start, at)
    return at
  }

  /** The end of the string at `at`. A string with no closing quote is an error. */
  private quoted(at: number, end: number): number {
    const after = this.stringEnd(at, end)
    if (after === -1) {
      this.fail(at, 'This string has no closing quote.')
    }
    return after
  }

  /** The end of the path, the number or the keyword in a literal at `start`. */
  private valuePath(start: number, end: number): number {
    const s = this.source
    let at = start
    while (at < end) {
      if (this.segmentStarts(at, start)) {
        at = this.pathSegment(at, end)
      } else if (VALUE_END.test(s[at]!)) {
        break
      } else {
        at += 1
      }
    }
    return at
  }

  /** The end of the path segment in brackets at `at`. A segment with no "]" is an error. */
  private pathSegment(at: number, end: number): number {
    const after = this.segmentEnd(at, end)
    if (after === -1) {
      this.fail(at, 'This path segment has no "]".')
    }
    return after
  }

  /**
   * Reads a sub-expression, `(helper ...)`, with the literals in it. A sub-expression that is a
   * hash literal, `(key=value)` (rule 32 of the grammar), becomes `(hash key=value)`.
   */
  private subExpression(start: number, end: number): number {
    const key = this.subStart(start, end)
    let at = this.subHelper(start, end)
    while (this.source[at] !== ')') {
      // A nested call is direct: a helper between would add a stack frame to each level.
      at = this.source[at] === '(' ? this.subExpression(at, end) : this.subPart(at, end)
      at = this.nextSubPart(start, at, end)
    }
    return this.subEnd(key, start, at)
  }

  /**
   * Reads the helper of the sub-expression at `start` when it is a name, and gives the offset of
   * the next part. A private name cannot be the helper.
   */
  private subHelper(start: number, end: number): number {
    const at = this.nextSubPart(start, start + 1, end)
    if (NOT_A_NAME.test(this.source[at]!)) {
      return at
    }
    const after = this.word(at, end)
    const name = this.privatePath(at, after)
    if (name !== -1) {
      this.fail(name, CALLEE)
    }
    return this.nextSubPart(start, after, end)
  }

  /** Starts the hash literal of a sub-expression, and gives the offset of its key, or -1. */
  private subStart(start: number, end: number): number {
    const key = this.hashLiteralKey(start + 1, end, false)
    if (key !== -1) {
      this.hashLiteral(start, key)
    }
    return key
  }

  /** The offset of the next part of the sub-expression at `start`, or of its ")". */
  private nextSubPart(start: number, from: number, end: number): number {
    const at = this.skipSpace(from, end)
    this.checkSubOpen(start, at, end)
    return at
  }

  /** Fails when the text ends, or a "]" or a "}" comes, before the ")" of a sub-expression. */
  private checkSubOpen(start: number, at: number, end: number): void {
    const char = this.source[at]
    if (at >= end || char === ']' || char === '}') {
      this.fail(start, 'This sub-expression has no ")".')
    }
  }

  /** Ends the sub-expression that starts at `start`, with its ")" at `at`. */
  private subEnd(key: number, start: number, at: number): number {
    if (key !== -1) {
      this.leave('hash', start, at + 1)
    }
    return at + 1
  }

  /** Reads the part of a sub-expression at `at`. */
  private subPart(at: number, end: number): number {
    const s = this.source
    const char = s[at]!
    if (isQuote(char)) {
      return this.quoted(at, end)
    }
    if (char === '[' && isSegmentPrefix(s[at - 1])) {
      return this.pathSegment(at, end)
    }
    if (isLiteralStart(char)) {
      return this.literal(char, at, end).end
    }
    const after = this.word(at, end)
    this.privatePath(at, after)
    return after
  }

  /**
   * Reads a template string at `start`. With a `${}`, it becomes `(concat ...)`: each text part
   * becomes a Glimmer string and each `${value}` becomes the value. With no `${}`, it becomes a
   * Glimmer string.
   *
   * The Handlebars lexer reads a string with /"(\\["]|[^"])*"/ and changes only `\"` to `"`
   * ("performAction", case 34). So the text keeps each backslash and each `"` becomes `\"`. A
   * text part cannot end in a backslash: the lexer reads a backslash before the closing quote as
   * an escape when a quote comes later in the template.
   */
  private templateString(start: number, end: number): Literal {
    if (this.quote) {
      this.fail(this.quote.offset, this.quote.reason)
    }
    this.enter('template', start)
    // The edit of the opening backtick. Its text is known at the end.
    const open = this.edit(start, start + 1, '')
    const parts: TemplateParts = { filled: [], after: [], before: [] }
    const closing = this.templateText(start, end, parts)
    this.leave('template', start, closing + 1)
    return this.templateCall(open, parts, closing + 1)
  }

  /** Reads the text and the values of the template string at `start`, and gives the offset of its "`". */
  private templateText(start: number, end: number, parts: TemplateParts): number {
    let at = this.textPart(start, start + 1, end, parts)
    while (this.source[at] !== '`') {
      parts.after.push(this.edit(at, at + 2, ''))
      // The value is read here: a helper between would add a stack frame to each level.
      at = this.templateValueEnd(at, this.value(this.templateValueStart(at, end), end), end)
      parts.before.push(this.edit(at, at + 1, ''))
      at = this.textPart(start, at + 1, end, parts)
    }
    parts.after.push(this.edit(at, at + 1, ''))
    return at
  }

  /** Reads the text part at `from`, and gives the offset of the "`" or the "${" after it. */
  private textPart(start: number, from: number, end: number, parts: TemplateParts): number {
    const s = this.source
    // The offset of the last escape, when the text part ends in a backslash from "\\".
    let backslash = -1
    let at = from
    this.checkTemplateOpen(start, at, end)
    while (!isTemplateDelimiter(s, at)) {
      const escape = s[at] === '\\' ? this.templateEscape(start, at, end) : ''
      backslash = escape === '\\' ? at : -1
      if (s[at] === '"') {
        this.edit(at, at + 1, '\\"')
      }
      at += escape === '' ? 1 : 2
      this.checkTemplateOpen(start, at, end)
    }
    this.noTrailingBackslash(backslash)
    parts.filled.push(at > from)
    return at
  }

  /** Fails when the text of the template string that starts at `start` ends at `at`. */
  private checkTemplateOpen(start: number, at: number, end: number): void {
    if (at >= end) {
      this.fail(start, 'This template string has no closing "`".')
    }
  }

  /** Changes the escape at `at` to its character, and gives the character. */
  private templateEscape(start: number, at: number, end: number): string {
    if (at + 1 >= end) {
      this.fail(start, 'This template string has no closing "`".')
    }
    const next = this.source[at + 1]!
    if (next !== '`' && next !== '$' && next !== '\\') {
      const shown = JSON.stringify(next).slice(1, -1)
      this.fail(
        at,
        `Unknown escape "\\${shown}". In a template string, a backslash escapes only "\`", "$" and "\\".`,
      )
    }
    this.edit(at, at + 2, next)
    return next
  }

  private noTrailingBackslash(backslash: number): void {
    if (backslash === -1) {
      return
    }
    this.fail(
      backslash,
      'A text part of a template string ends in a backslash. This is not supported: Glimmer reads a backslash before the closing quote of a string as an escape.',
    )
  }

  /** Writes the delimiters of the template string: a `(concat ...)` call, or a string. */
  private templateCall(open: Edit, parts: TemplateParts, end: number): Literal {
    const { filled, after, before } = parts
    const close = after[after.length - 1]!
    const values = before.length
    if (values === 0) {
      open.text = '"'
      close.text = '"'
      return { end, call: undefined }
    }
    this.need('concat')
    open.text = filled[0] ? '(concat "' : '(concat'
    for (let i = 0; i < values; i += 1) {
      after[i]!.text = filled[i] ? '" ' : ' '
      before[i]!.text = filled[i + 1] ? ' "' : ''
    }
    close.text = filled[values] ? '")' : ')'
    return { end, call: { open, close } }
  }

  /** The offset of the value of the `${}` at `dollar`. A `${}` with no value is an error. */
  private templateValueStart(dollar: number, end: number): number {
    const at = this.skipSpace(dollar + 2, end)
    if (at >= end) {
      this.fail(dollar, 'This "${" has no "}".')
    }
    if (this.source[at] === '}') {
      this.fail(dollar, 'This "${}" has no value. Write a value in it, for example ${@name}.')
    }
    return at
  }

  /** The offset of the "}" of the `${}` at `dollar`, after its value that ends at `valueEnd`. */
  private templateValueEnd(dollar: number, valueEnd: number, end: number): number {
    const at = this.skipSpace(valueEnd, end)
    if (at >= end) {
      this.fail(dollar, 'This "${" has no "}".')
    }
    if (this.source[at] !== '}') {
      this.fail(
        at,
        'Expected "}" after the value of "${". Put a helper call in parentheses: ${(helper arg)}.',
      )
    }
    return at
  }

  /**
   * A block param named "array", "hash", "concat" or "get" hides the helper. In ember-source
   * 7.4.2 the auto-import-builtins plugin uses a local name before the keyword (`hasLocal`):
   * node_modules/ember-source/dist/dev/packages/@ember/template-compiler/lib/plugins/
   * auto-import-builtins.js. In loose mode a block param also comes before a global helper. The
   * check does not know the scope of a block, so it stops for each block param of the template
   * with that name.
   */
  private checkBlockParams(start: number, end: number): void {
    if (this.inTemplate.size === 0) {
      return
    }
    const params = /\bas\s+\|([^|]*)\|/g
    params.lastIndex = start
    for (let match = params.exec(this.source); match; match = params.exec(this.source)) {
      if (match.index + match[0].length > end) {
        break
      }
      this.checkParamNames(match[1]!, match.index + match[0].indexOf('|') + 1)
    }
  }

  /** Stops for a block param, in the text `names` at `namesStart`, that hides a needed helper. */
  private checkParamNames(names: string, namesStart: number): void {
    const words = /\S+/g
    for (let name = words.exec(names); name; name = words.exec(names)) {
      const helper = name[0]
      if (isHelperName(helper) && this.inTemplate.has(helper)) {
        this.fail(namesStart + name.index, blockParamMessage(helper))
      }
    }
  }
}

/** True when `name` is the name of a helper that the rewrite calls. */
export const isHelperName = (name: string): name is HelperName =>
  name === 'array' || name === 'hash' || name === 'concat' || name === 'get'

const blockParamMessage = (helper: HelperName): string =>
  `The block param "${helper}" hides the ${helper} helper that ${needs(helper)} needs. Rename the block param.`

/** What needs the helper: "a literal", "a template string" or "a private name". */
export const needs = (helper: HelperName): string =>
  helper === 'concat' ? 'a template string' : helper === 'get' ? 'a private name' : 'a literal'

/** Applies the edits, in the order of their start, to the source. */
export function applyEdits(source: string, edits: readonly Edit[]): string {
  let result = ''
  let at = 0
  for (const edit of edits) {
    result += source.slice(at, edit.start) + edit.text
    at = edit.end
  }
  return result + source.slice(at)
}
