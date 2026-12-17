import type { Edit } from './scan.js'

/** A source map, version 3: https://tc39.es/ecma426/ */
export interface SourceMap {
  version: 3
  file: string
  sources: string[]
  sourcesContent: string[]
  names: string[]
  mappings: string
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function vlq(value: number): string {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1
  let result = ''
  do {
    let digit = rest & 31
    rest >>>= 5
    if (rest > 0) {
      digit |= 32
    }
    result += BASE64[digit]
  } while (rest > 0)
  return result
}

const kindOf = (char: string) => (/\s/.test(char) ? 0 : /[\w$@]/.test(char) ? 1 : 2)

/** True when a segment starts at `i`: at a line start, at `start`, or at a new word. */
function startsSegment(source: string, i: number, start: number): boolean {
  const before = source[i - 1]
  if (i === start || before === undefined || before === '\n') {
    return true
  }
  const kind = kindOf(source[i]!)
  return kind !== 0 && kind !== kindOf(before)
}

/**
 * Gives the source map of `applyEdits(source, edits)`. Each line, each edit and each word of the
 * text that does not change starts a segment, as magic-string does with `hires: 'boundary'`.
 */
export function sourceMap(source: string, edits: readonly Edit[], filename: string): SourceMap {
  const lines: string[] = []
  let segments: string[] = []
  let column = 0
  let previous = { column: 0, line: 0, sourceColumn: 0 }
  let line = 0
  let sourceColumn = 0
  const mark = () => {
    segments.push(
      vlq(column - previous.column) +
        'A' +
        vlq(line - previous.line) +
        vlq(sourceColumn - previous.sourceColumn),
    )
    previous = { column, line, sourceColumn }
  }
  // Reads the source text at [start, end). The text is in the result too when `kept` is true.
  const read = (start: number, end: number, kept: boolean) => {
    for (let i = start; i < end; i += 1) {
      const char = source[i]!
      if (char === '\n') {
        if (kept) {
          lines.push(segments.join(','))
          segments = []
          column = 0
          previous = { ...previous, column: 0 }
        }
        line += 1
        sourceColumn = 0
        continue
      }
      if (kept) {
        if (startsSegment(source, i, start)) {
          mark()
        }
        column += 1
      }
      sourceColumn += 1
    }
  }
  let at = 0
  for (const edit of edits) {
    read(at, edit.start, true)
    if (edit.text.length > 0) {
      mark()
      column += edit.text.length
    }
    read(edit.start, edit.end, false)
    at = edit.end
  }
  read(at, source.length, true)
  lines.push(segments.join(','))
  return {
    version: 3,
    file: filename,
    sources: [filename],
    sourcesContent: [source],
    names: [],
    mappings: lines.join(';'),
  }
}
