// The edit of the Vite config: `veneerLiterals()` from '@veneer-ts/compiler/vite' goes first in
// the plugins list. The plugin has `enforce: 'pre'` (packages/compiler/src/vite.ts), so Vite runs
// it before the plugins that compile the templates in each place of the list. The first place
// makes the order clear to a reader.
//
// The edit is a careful text edit, not a parse: it knows one shape, a config with one
// `plugins: [` list. For a different shape it stops with a `ViteConfigError`. After each edit,
// content-tag parses the result, so an edit never gives a config that does not parse.
import { Preprocessor } from 'content-tag'
import { applyEdits, type Edit } from './changes.js'
import {
  codeOnly,
  namedImports,
  occurrences,
  removeSpecifiers,
  wholeLines,
  type NamedImport,
} from './script.js'

export const PLUGIN = 'veneerLiterals'
export const PLUGIN_MODULE = '@veneer-ts/compiler/vite'

/** A Vite config that the edit does not know. */
export class ViteConfigError extends Error {
  override name = 'ViteConfigError'
}

/** The names of the Vite config, in the order that Vite reads them. */
export const VITE_CONFIGS = [
  'vite.config.js',
  'vite.config.mjs',
  'vite.config.ts',
  'vite.config.cjs',
  'vite.config.mts',
  'vite.config.cts',
]

function pluginImport(source: string, code: string) {
  return namedImports(source, code).find(
    statement =>
      statement.from === PLUGIN_MODULE &&
      statement.specifiers.some(specifier => specifier.text === PLUGIN),
  )
}

/** The offsets of each `veneerLiterals(` call in the code. */
function pluginCalls(code: string): number[] {
  return occurrences(code, PLUGIN).filter(offset =>
    /^\s*\(/.test(code.slice(offset + PLUGIN.length)),
  )
}

/** `true` when the config imports `veneerLiterals` and calls it. */
export function hasVeneerLiterals(source: string): boolean {
  const code = codeOnly(source)
  return pluginImport(source, code) !== undefined && pluginCalls(code).length > 0
}

function checkParses(result: string, filename: string, what: string): string {
  try {
    new Preprocessor().parse(result, { filename })
  } catch (error) {
    throw new ViteConfigError(
      `${filename}: the edit gives a config that does not parse (${String(error)}). ${what}`,
    )
  }
  return result
}

const byHand = (filename: string) =>
  `Add it by hand: import { ${PLUGIN} } from '${PLUGIN_MODULE}', and put ${PLUGIN}() first in the plugins of ${filename}.`

/** Stops for a config that has a part of the plugin, or a form that the edit does not know. */
function checkEditable(code: string, filename: string, state: PluginState): void {
  if (state.imported || state.called || occurrences(code, PLUGIN).length > 0) {
    throw new ViteConfigError(
      `${filename} has ${PLUGIN}, but not the import and the call in the plugins. ${byHand(filename)}`,
    )
  }
  const esm = /(?<![\w$.])(import|export)(?![\w$])/.test(code)
  if (!esm && /(?<![\w$.])(require\s*\(|module\.exports)/.test(code)) {
    throw new ViteConfigError(
      `${filename} is a CommonJS module. Veneer needs a config that is an ES module (vite.config.mjs).`,
    )
  }
}

interface PluginState {
  imported: boolean
  called: boolean
}

/** The offset of the "[" of the one `plugins: [` list of the config. */
function pluginsBracket(code: string, filename: string): number {
  const lists = [...code.matchAll(/(?<![\w$])plugins\s*:\s*\[/g)]
  if (lists.length === 0) {
    throw new ViteConfigError(`${filename} has no "plugins: [" list. ${byHand(filename)}`)
  }
  if (lists.length > 1) {
    throw new ViteConfigError(
      `${filename} has two or more "plugins: [" lists, and the codemod does not know which one is the app's. ${byHand(filename)}`,
    )
  }
  return lists[0]!.index + lists[0]![0].length - 1
}

/** Adds the import of `veneerLiterals` and the call first in the plugins list. */
export function addVeneerLiterals(source: string, filename: string): string {
  const code = codeOnly(source)
  const state = {
    imported: pluginImport(source, code) !== undefined,
    called: pluginCalls(code).length > 0,
  }
  if (state.imported && state.called) return source
  checkEditable(code, filename, state)
  const bracket = pluginsBracket(code, filename)
  const edits: Edit[] = [pluginEdit(source, code, bracket), importEdit(source, code)]
  const result = checkParses(applyEdits(source, edits), filename, byHand(filename))
  if (!hasVeneerLiterals(result)) {
    throw new ViteConfigError(
      `${filename}: the codemod found no place for the import of ${PLUGIN}. ${byHand(filename)}`,
    )
  }
  return result
}

/** The edit for a list with its items on lines of its own: a new line before the first item. */
function ownLineEdit(source: string, lineEnd: number): Edit {
  let lineStart = lineEnd + 1
  while (/^[ \t]*\r?$/.test(source.slice(lineStart, source.indexOf('\n', lineStart)))) {
    lineStart = source.indexOf('\n', lineStart) + 1
  }
  const line = source.slice(lineStart)
  let indent = /^[ \t]*/.exec(line)![0]
  if (line.trimStart().startsWith(']')) indent += '  '
  const eol = source[lineEnd - 1] === '\r' ? '\r\n' : '\n'
  return { start: lineStart, end: lineStart, text: `${indent}${PLUGIN}(),${eol}` }
}

function pluginEdit(source: string, code: string, bracket: number): Edit {
  const lineEnd = code.indexOf('\n', bracket)
  const restOfLine = code.slice(bracket + 1, lineEnd === -1 ? code.length : lineEnd)
  // A list on lines of its own: the plugin goes on a new line before the first item.
  if (lineEnd !== -1 && /^\s*$/.test(restOfLine)) return ownLineEdit(source, lineEnd)
  let first = bracket + 1
  while (/\s/.test(code[first] ?? '')) first += 1
  const text = code[first] === ']' ? `${PLUGIN}()` : `${PLUGIN}(), `
  return { start: first, end: first, text }
}

/** The end and the style of an import statement. */
interface ImportStyle {
  end: number
  quote: string
  semicolon: boolean
}

/** The last import statement of the config, or `null` when it has none. */
function lastImport(source: string, code: string): ImportStyle | null {
  const statement = /import[\s\S]*?(['"])[^'"\n]*\1([ \t]*;)?/y
  let last: ImportStyle | null = null
  for (const match of code.matchAll(/(?<![\w$.])import(?=\s*[\w${*'"])/g)) {
    statement.lastIndex = match.index
    const parsed = statement.exec(source)
    if (!parsed) continue
    last = {
      end: match.index + parsed[0].length,
      quote: parsed[1]!,
      semicolon: parsed[2] !== undefined,
    }
  }
  return last
}

function importText(quote: string, semicolon: boolean): string {
  return `import { ${PLUGIN} } from ${quote}${PLUGIN_MODULE}${quote}${semicolon ? ';' : ''}`
}

/** The edit that adds the import after the last import, or at the start of the config. */
function importEdit(source: string, code: string): Edit {
  const last = lastImport(source, code)
  if (last === null) {
    const text = importText("'", /;[ \t]*\r?$/m.test(code))
    const start = source.startsWith('#!') ? source.indexOf('\n') + 1 : 0
    return { start, end: start, text: `${text}${source.includes('\r\n') ? '\r\n' : '\n'}` }
  }
  const text = importText(last.quote, last.semicolon)
  const newline = source.indexOf('\n', last.end)
  const at = newline === -1 ? source.length : newline + 1
  const eol = source[newline - 1] === '\r' ? '\r\n' : '\n'
  return { start: at, end: at, text: newline === -1 ? `\n${text}` : `${text}${eol}` }
}

/** The edit that removes the plugin whose call starts at `start` from the plugins list. */
function pluginRemoval(source: string, code: string, start: number, filename: string): Edit {
  const end = closingParen(code, code.indexOf('(', start))
  if (end === -1) throw new ViteConfigError(`${filename}: the call of ${PLUGIN} has no ")".`)
  if (!isWholeItem(code, start, end)) {
    throw new ViteConfigError(
      `${filename}: the call of ${PLUGIN} is a part of an item. Remove ${PLUGIN} from ${filename} by hand.`,
    )
  }
  return removeItem(source, code, { start, end })
}

/** The edits that remove the plugin from its import. */
function importRemoval(source: string, statement: NamedImport, filename: string): Edit[] {
  if (statement.specifiers.length === 1) {
    return [wholeLines(source, statement.start, statement.end)]
  }
  const edits = removeSpecifiers(source, statement, new Set([PLUGIN]))
  if (!edits) throw new ViteConfigError(`${filename}: remove the import of ${PLUGIN} by hand.`)
  return edits
}

/** Removes the import and each call of `veneerLiterals`: the reverse of `addVeneerLiterals`. */
export function removeVeneerLiterals(source: string, filename: string): string {
  const code = codeOnly(source)
  const edits: Edit[] = []
  for (const start of pluginCalls(code)) {
    edits.push(pluginRemoval(source, code, start, filename))
  }
  const statement = pluginImport(source, code)
  if (statement) edits.push(...importRemoval(source, statement, filename))
  if (edits.length === 0) return source
  return checkParses(
    applyEdits(source, edits),
    filename,
    `Remove ${PLUGIN} from ${filename} by hand.`,
  )
}

/** The offset after the ")" that closes the "(" at `open`, or -1. */
function closingParen(code: string, open: number): number {
  let depth = 0
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === '(') depth += 1
    else if (code[i] === ')') {
      depth -= 1
      if (depth === 0) return i + 1
    }
  }
  return -1
}

/** `true` when [start, end) is a full item of a list, not a part of an expression. */
function isWholeItem(code: string, start: number, end: number): boolean {
  return /[[,]\s*$/.test(code.slice(0, start)) && /^\s*[\],]/.test(code.slice(end))
}

/** The edit that removes the lines of an item that is on lines of its own, or `null`. */
function ownLines(source: string, code: string, item: { start: number; end: number }): Edit | null {
  const lineStart = source.lastIndexOf('\n', item.start - 1) + 1
  const newline = source.indexOf('\n', item.end)
  const lineEnd = newline === -1 ? source.length : newline + 1
  const alone =
    /^[ \t]*$/.test(source.slice(lineStart, item.start)) &&
    /^[ \t]*,?\s*$/.test(code.slice(item.end, lineEnd))
  return alone ? { start: lineStart, end: lineEnd, text: '' } : null
}

/** The edit that removes the list item at [start, end) with its comma. */
function removeItem(source: string, code: string, item: { start: number; end: number }): Edit {
  const { start, end } = item
  const lines = ownLines(source, code, item)
  if (lines) return lines
  const after = spacesAfterComma(code, end)
  if (after !== -1) return { start, end: after, text: '' }
  let previous = start - 1
  while (/\s/.test(code[previous] ?? '')) previous -= 1
  if (code[previous] === ',') return { start: previous, end, text: '' }
  return { start, end, text: '' }
}

/** The offset after a comma that follows `from` on the line, and its spaces, or -1. */
function spacesAfterComma(code: string, from: number): number {
  let next = from
  while (/[ \t]/.test(code[next] ?? '')) next += 1
  if (code[next] !== ',') return -1
  let after = next + 1
  while (/[ \t]/.test(code[after] ?? '')) after += 1
  return after
}
