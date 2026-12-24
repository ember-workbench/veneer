// A small reader for the JavaScript of a .gjs or .gts module. It is not a parser: it finds the
// comments, the strings, the template literals and the regular expressions, so that a search for
// a brace or a name sees only code. It is a copy of `codeOnly` in packages/codemod/src/script.ts.
// The codemod uses the compiler, not the reverse, so the compiler keeps its own copy.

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
 * offset is the same as in the source. With `keepQuotes`, the quotes of a string stay too.
 */
export function codeOnly(source: string, keepQuotes = false): string {
  return new CodeReader(source, keepQuotes).read()
}

class CodeReader {
  private readonly out: string[]
  // The brace depth at each open "${" of a template literal.
  private readonly templates: number[] = []
  private depth = 0
  // The last character of code that is not a space, and the last word.
  private previous = ''
  private word = ''
  private inWord = false
  private at = 0
  private readonly source: string
  private readonly keepQuotes: boolean

  constructor(source: string, keepQuotes: boolean) {
    this.source = source
    this.keepQuotes = keepQuotes
    this.out = source.split('')
  }

  read(): string {
    while (this.at < this.source.length) this.step()
    return this.out.join('')
  }

  private blank(from: number, to: number): void {
    for (let k = from; k < to && k < this.out.length; k += 1) {
      if (this.out[k] !== '\n' && this.out[k] !== '\r') {
        this.out[k] = ' '
      }
    }
  }

  private step(): void {
    const char = this.source[this.at]!
    if (char === '/') {
      return this.slash()
    }
    if (char === '"' || char === "'") {
      return this.string(char)
    }
    if (char === '`') {
      return this.template()
    }
    if (char === '}' && this.closesTemplateValue()) {
      return this.resumeTemplate()
    }
    this.code(char)
  }

  /** A "/" starts a comment, a regular expression, or is code (a division). */
  private slash(): void {
    const next = this.source[this.at + 1]
    if (next === '/') {
      return this.comment(this.source.indexOf('\n', this.at), 0)
    }
    if (next === '*') {
      return this.comment(this.source.indexOf('*/', this.at + 2), 2)
    }
    if (startsValue(this.previous, this.word)) {
      return this.regex()
    }
    this.code('/')
  }

  /** Blanks the comment at the cursor. `end` is the offset of its end text, or -1. */
  private comment(end: number, length: number): void {
    const stop = end === -1 ? this.source.length : end + length
    this.blank(this.at, stop)
    this.at = stop
  }

  private string(quote: string): void {
    const s = this.source
    let i = this.at + 1
    while (i < s.length && s[i] !== quote && s[i] !== '\n') {
      i += s[i] === '\\' ? 2 : 1
    }
    if (this.keepQuotes) {
      this.blank(this.at + 1, i)
    } else {
      this.blank(this.at, i + 1)
    }
    this.at = i + 1
    this.previous = 'a'
    this.endWord()
  }

  private template(): void {
    this.at = this.templateText(this.at + 1)
    this.endWord()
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

  /** True when the "}" at the cursor ends the code of a `${}` in a template literal. */
  private closesTemplateValue(): boolean {
    return this.templates.length > 0 && this.templates.at(-1) === this.depth - 1
  }

  private resumeTemplate(): void {
    this.templates.pop()
    this.depth -= 1
    this.at = this.templateText(this.at + 1)
    this.word = ''
  }

  private endWord(): void {
    this.word = ''
    this.inWord = false
  }

  /** A character of code: it changes the depth, the last word and the last character. */
  private code(char: string): void {
    const space = /\s/.test(char)
    if (char === '{') {
      this.depth += 1
    }
    if (char === '}') {
      this.depth -= 1
    }
    this.readWord(char, space)
    if (!space) {
      this.previous = char
    }
    this.at += 1
  }

  /** Adds a character of a word to the last word. A space ends the word, and keeps it. */
  private readWord(char: string, space: boolean): void {
    if (/[\w$]/.test(char)) {
      this.word = this.inWord ? this.word + char : char
      this.inWord = true
      return
    }
    this.inWord = false
    if (!space) {
      this.word = ''
    }
  }

  /** Blanks the text of a template literal from `from`, and gives the offset after its end. */
  private templateText(from: number): number {
    const s = this.source
    let i = from
    while (i < s.length) {
      const char = s[i]
      if (char === '\\') {
        i += 2
      } else if (char === '`') {
        this.blank(from - 1, i + 1)
        this.previous = 'a'
        return i + 1
      } else if (char === '$' && s[i + 1] === '{') {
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
  if (previous === '') {
    return true
  }
  if (/[\w$]/.test(previous)) {
    return KEYWORDS_BEFORE_A_VALUE.has(word)
  }
  return previous !== ')' && previous !== ']' && previous !== '}'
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
    if (char === '/' && !inClass) {
      return flagsEnd(source, i + 1)
    }
    inClass = char === '[' || (inClass && char !== ']')
    i += 1
  }
  return -1
}

/** The end of the flags of a regular expression, from the offset after its closing "/". */
function flagsEnd(source: string, from: number): number {
  let i = from
  while (i < source.length && /[a-z]/i.test(source[i]!)) i += 1
  return i
}
