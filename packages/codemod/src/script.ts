// A small reader for the JavaScript of a .gjs or .gts module and of a Vite config. It is not a
// parser: it finds the comments, the strings and the regular expressions, so that a search for
// a name or a token sees only code.
import type { Edit } from './changes.js'

const KEYWORDS_BEFORE_A_VALUE = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
])

/**
 * Gives the source with a space in place of each character of a comment, a string, the text of a
 * template literal (the code in `${}` stays) and a regular expression. The newlines stay, so each
 * offset is the same as in the source.
 */
export function codeOnly(source: string): string {
  return new CodeReader(source).run()
}

class CodeReader {
  private readonly source: string
  private readonly out: string[]
  /** The brace depth at each open "${" of a template literal. */
  private readonly templates: number[] = []
  private depth = 0
  /** The last character of code that is not a space, and the last word. */
  private previous = ''
  private word = ''
  private inWord = false
  private at = 0

  constructor(source: string) {
    this.source = source
    this.out = source.split('')
  }

  run(): string {
    while (this.at < this.source.length) this.step()
    return this.out.join('')
  }

  private blank(from: number, to: number): void {
    for (let k = from; k < to && k < this.out.length; k += 1) {
      if (this.out[k] !== '\n' && this.out[k] !== '\r') this.out[k] = ' '
    }
  }

  private step(): void {
    const char = this.source[this.at]!
    if (char === '/') return this.slash()
    if (char === '"' || char === "'") return this.string(char)
    if (char === '`') return this.templateStart()
    if (char === '}' && this.templates.at(-1) === this.depth - 1) return this.templateResume()
    this.code(char)
  }

  /** A "/" starts a comment, a regular expression or a division. */
  private slash(): void {
    const next = this.source[this.at + 1]
    if (next === '/') return this.comment(this.source.indexOf('\n', this.at), 0)
    if (next === '*') return this.comment(this.source.indexOf('*/', this.at + 2), 2)
    if (startsValue(this.previous, this.word)) return this.regex()
    this.code('/')
  }

  /** Blanks a comment that ends at `end` (-1 for a comment that has no end). */
  private comment(end: number, length: number): void {
    const stop = end === -1 ? this.source.length : end + length
    this.blank(this.at, stop)
    this.at = stop
  }

  private string(quote: string): void {
    let i = this.at + 1
    while (i < this.source.length && this.source[i] !== quote && this.source[i] !== '\n') {
      i += this.source[i] === '\\' ? 2 : 1
    }
    this.blank(this.at, i + 1)
    this.at = i + 1
    this.previous = 'a'
    this.word = ''
    this.inWord = false
  }

  private templateStart(): void {
    this.at = this.templateText(this.at + 1)
    this.word = ''
    this.inWord = false
  }

  private templateResume(): void {
    this.templates.pop()
    this.depth -= 1
    this.at = this.templateText(this.at + 1)
    this.word = ''
  }

  private regex(): void {
    const end = regexEnd(this.source, this.at)
    if (end === -1) {
      this.previous = '/'
      this.at += 1
    } else {
      this.blank(this.at, end)
      this.at = end
      this.previous = 'a'
    }
    this.word = ''
  }

  /** Code that is not a comment, a string or a regular expression. */
  private code(char: string): void {
    if (char === '{') this.depth += 1
    if (char === '}') this.depth -= 1
    if (/[\w$]/.test(char)) {
      this.word = this.inWord ? this.word + char : char
      this.inWord = true
    } else {
      this.inWord = false
      if (!/\s/.test(char)) this.word = ''
    }
    if (!/\s/.test(char)) this.previous = char
    this.at += 1
  }

  /** The text of a template literal, from `from`. Gives the offset after the text. */
  private templateText(from: number): number {
    let i = from
    while (i < this.source.length) {
      const char = this.source[i]
      if (char === '\\') {
        i += 2
      } else if (char === '`') {
        this.blank(from - 1, i + 1)
        this.previous = 'a'
        return i + 1
      } else if (char === '$' && this.source[i + 1] === '{') {
        this.blank(from - 1, i + 2)
        this.templates.push(this.depth)
        this.depth += 1
        this.previous = '{'
        return i + 2
      } else {
        i += 1
      }
    }
    this.blank(from - 1, i)
    return i
  }
}

/** A "/" at this place starts a regular expression, not a division. */
function startsValue(previous: string, word: string): boolean {
  if (previous === '') return true
  if (/[\w$]/.test(previous)) return KEYWORDS_BEFORE_A_VALUE.has(word)
  return previous !== ')' && previous !== ']' && previous !== '}'
}

/** The offset after the flags of a regular expression, from the offset after its last "/". */
function afterFlags(source: string, from: number): number {
  let i = from
  while (i < source.length && /[a-z]/i.test(source[i]!)) i += 1
  return i
}

/** The end of the regular expression at `start`, or -1 when no "/" closes it on the line. */
function regexEnd(source: string, start: number): number {
  let i = start + 1
  let inClass = false
  while (i < source.length && source[i] !== '\n') {
    const char = source[i]
    if (char === '\\') {
      i += 2
      continue
    }
    if (char === '/' && !inClass) return afterFlags(source, i + 1)
    if (char === '[') inClass = true
    else if (char === ']') inClass = false
    i += 1
  }
  return -1
}

/** The offsets of each use of a name in code: not a property (`a.name`) and not a part of a name.
 * A name after a spread (`...name`) is a use. */
export function occurrences(code: string, name: string): number[] {
  const found: number[] = []
  const pattern = new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g')
  for (let match = pattern.exec(code); match; match = pattern.exec(code)) {
    if (/(?<!\.\.)\.\s*$/.test(code.slice(Math.max(0, match.index - 20), match.index))) continue
    found.push(match.index)
  }
  return found
}

/** A specifier of a named import. */
export interface Specifier {
  /** The text of the specifier, with no spaces around it: `hash`, `hash as h`. */
  text: string
  start: number
  end: number
}

/** An `import { ... } from '<from>'` statement. */
export interface NamedImport {
  from: string
  start: number
  /** The end of the statement, after ";" when the statement has one. */
  end: number
  /** The offsets of "{" and "}". */
  open: number
  close: number
  specifiers: Specifier[]
}

/**
 * Finds each `import { ... } from '...'` statement of a module (`import type` statements are not
 * in the list). `code` is `codeOnly(source)`: an "import" in a comment or a string does not count.
 */
export function namedImports(source: string, code: string): NamedImport[] {
  const found: NamedImport[] = []
  const keyword = /(?<![\w$.])import(?![\w$])/g
  const statement = /import\s*\{([^}]*)\}\s*from\s*(['"])([^'"\n]*)\2([ \t]*;)?/y
  for (let match = keyword.exec(code); match; match = keyword.exec(code)) {
    statement.lastIndex = match.index
    const parsed = statement.exec(source)
    if (!parsed) continue
    const open = source.indexOf('{', match.index)
    const close = open + 1 + parsed[1]!.length
    const specifiers: Specifier[] = []
    let offset = open + 1
    for (const part of parsed[1]!.split(',')) {
      const text = part.trim()
      if (text !== '') {
        const start = offset + part.indexOf(text)
        specifiers.push({ text, start, end: start + text.length })
      }
      offset += part.length + 1
    }
    found.push({
      from: parsed[3]!,
      start: match.index,
      end: match.index + parsed[0].length,
      open,
      close,
      specifiers,
    })
  }
  return found
}

/** The edit of an import on one line, with only the specifiers that stay. */
function oneLineEdit(statement: NamedImport, inner: string, kept: readonly Specifier[]): Edit {
  const lead = /^\s*/.exec(inner)![0]
  const trail = /,?\s*$/.exec(inner)![0]
  const text = lead + kept.map(specifier => specifier.text).join(', ') + trail
  return { start: statement.open + 1, end: statement.close, text }
}

/** The edit that removes the line of a specifier, or `null` when other text is on the line. */
function specifierLineEdit(source: string, specifier: Specifier): Edit | null {
  const lineStart = source.lastIndexOf('\n', specifier.start - 1) + 1
  const lineEnd = source.indexOf('\n', specifier.end)
  const before = source.slice(lineStart, specifier.start)
  const after = source.slice(specifier.end, lineEnd)
  if (lineEnd === -1 || !/^\s*$/.test(before) || !/^,?\s*$/.test(after)) return null
  return { start: lineStart, end: lineEnd + 1, text: '' }
}

/**
 * The edits that remove some specifiers of an import. With no specifier left, the statement goes
 * (with its line, when it is on a line of its own). Gives `null` when the format of the import is
 * not one that the edit knows: specifiers on lines of their own, or all on one line.
 */
export function removeSpecifiers(
  source: string,
  statement: NamedImport,
  remove: ReadonlySet<string>,
): Edit[] | null {
  const kept = statement.specifiers.filter(specifier => !remove.has(specifier.text))
  if (kept.length === statement.specifiers.length) return []
  if (kept.length === 0) return [wholeLines(source, statement.start, statement.end)]
  const inner = source.slice(statement.open + 1, statement.close)
  if (!inner.includes('\n')) return [oneLineEdit(statement, inner, kept)]
  const edits: Edit[] = []
  for (const specifier of statement.specifiers) {
    if (!remove.has(specifier.text)) continue
    const edit = specifierLineEdit(source, specifier)
    if (edit === null) return null
    edits.push(edit)
  }
  return edits
}

/**
 * An edit that removes [start, end). When only spaces are around it on its lines, the edit
 * removes the lines too.
 */
export function wholeLines(source: string, start: number, end: number): Edit {
  const lineStart = source.lastIndexOf('\n', start - 1) + 1
  const newline = source.indexOf('\n', end)
  const lineEnd = newline === -1 ? source.length : newline + 1
  if (/^[ \t]*$/.test(source.slice(lineStart, start)) && /^\s*$/.test(source.slice(end, lineEnd))) {
    return { start: lineStart, end: lineEnd, text: '' }
  }
  return { start, end, text: '' }
}
