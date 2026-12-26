// The tests that `veneer adopt` writes into the app, one for each file that it changes. They run
// in Node with `node --test` and import only node built-ins and @veneer-ts/compiler, so they need
// no test runner and nothing from the Veneer repository.
//
// `veneer eject` reads two values back from a test: the text of a template file from before
// `veneer adopt` (with the changes of its Veneer build), and the ember-source range from before
// the alias. It removes only the files that start with the marker.
import type { Change } from './changes.js'
import { locator } from './template.js'

/** The first words of each test that `veneer adopt` writes. */
export const MARKER = '// Written by veneer adopt.'

/** The folder of the tests, in the app. */
export const TESTS_FOLDER = 'tests/veneer'

/** The script that runs the tests. `node --test <folder>` reads a folder as one module, so the
 * script gives Node a glob (Node 21 and later). */
export const TEST_SCRIPT = 'node --test "tests/veneer/**/*.test.mjs"'

const HEADER = `${MARKER} veneer eject removes this file.`

/** The path of the test of a file, from the root of the app. */
export function testPath(file: string): string {
  return `${TESTS_FOLDER}/${file}.test.mjs`
}

/** The path from the folder of the test of `file` to the root of the app. */
function rootFrom(file: string): string {
  const depth = TESTS_FOLDER.split('/').length + file.split('/').length - 1
  return Array.from({ length: depth }, () => '..').join('/')
}

const quote = (text: string) => (/^[^'\\\n\r]*$/.test(text) ? `'${text}'` : JSON.stringify(text))

function templateLiteral(text: string): string {
  const escaped = text
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${')
    .replace(/\r/g, '\\r')
  return `\`${escaped}\``
}

export interface TemplateTestInput {
  /** The path of the template file, from the root of the app, with "/". */
  file: string
  /** The text of the file before `veneer adopt`. */
  original: string
  /** The differences between `original` and the Veneer build of the file after the rewrite. */
  changes: readonly Change[]
}

/** The notes that tell why a change is in the list of changes. */
function changeNotes(changes: readonly Change[]): string[] {
  const notes: string[] = []
  if (changes.some(change => change.insert === ' ')) {
    notes.push(
      '// - A space after "{{" and before "}}" of an object that is a full mustache: the Veneer',
      '//   build of `{{ { a: 1 } }}` is `{{ hash a=1 }}`. Glimmer ignores these spaces.',
    )
  }
  if (changes.some(change => change.remove !== '')) {
    notes.push(
      "// - The import of array or hash from '@ember/helper' goes. In ember-source 7.1 and",
      '//   later, array and hash are keywords in strict mode, so the template needs no import.',
    )
  }
  return notes
}

/** The lines of a template test before the changes: the imports and the text from before. */
function templateHeader(file: string, original: string): string[] {
  return [
    HEADER,
    '//',
    `// The Veneer build of ${file} must give Ember the same template as before veneer adopt.`,
    `// Run: ${TEST_SCRIPT}`,
    "import assert from 'node:assert/strict'",
    "import { readFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    "import { test } from 'node:test'",
    "import { transformModule } from '@veneer-ts/compiler'",
    '',
    `const file = ${quote(file)}`,
    `const root = join(import.meta.dirname, '${rootFrom(file)}')`,
    '',
    `// ${file} before veneer adopt.`,
    `const original = ${templateLiteral(original)}`,
    '',
  ]
}

/** The lines of a template test that list the changes, and the function that applies them. */
function changesBlock(changes: readonly Change[], original: string): string[] {
  const position = locator(original)
  return [
    '// The Veneer build is the file from before veneer adopt with these changes. Each change',
    '// is at a line and a column of the file from before veneer adopt.',
    ...changeNotes(changes),
    'const changes = [',
    ...changes.map(change => {
      const { line, column } = position(change.offset)
      return `  { line: ${line}, column: ${column}, remove: ${JSON.stringify(change.remove)}, insert: ${JSON.stringify(change.insert)} },`
    }),
    ']',
    '',
    'function withChanges(text) {',
    '  const starts = [0]',
    "  for (let i = text.indexOf('\\n'); i !== -1; i = text.indexOf('\\n', i + 1)) starts.push(i + 1)",
    '  let result = text',
    '  for (const { line, column, remove, insert } of [...changes].reverse()) {',
    '    const at = starts[line - 1] + column - 1',
    '    assert.equal(result.slice(at, at + remove.length), remove)',
    '    result = result.slice(0, at) + insert + result.slice(at + remove.length)',
    '  }',
    '  return result',
    '}',
    '',
  ]
}

/** The tests of a template test: the file reads, and its Veneer build is `expected`. */
function templateChecks(file: string, expected: string): string[] {
  return [
    `test(${quote(`${file}: the Veneer compiler reads each literal`)}, () => {`,
    "  const source = readFileSync(join(root, file), 'utf8')",
    '  assert.doesNotThrow(() => transformModule(source, file))',
    '})',
    '',
    `test(${quote(`${file}: the Veneer build is the template from before veneer adopt`)}, () => {`,
    "  const source = readFileSync(join(root, file), 'utf8')",
    `  assert.equal(transformModule(source, file).code, ${expected})`,
    '})',
    '',
  ]
}

/** The test of a template file: its Veneer build must be the file from before `veneer adopt`. */
export function templateTest({ file, original, changes }: TemplateTestInput): string {
  const hasChanges = changes.length > 0
  return [
    ...templateHeader(file, original),
    ...(hasChanges ? changesBlock(changes, original) : []),
    ...templateChecks(file, hasChanges ? 'withChanges(original)' : 'original'),
  ].join('\n')
}

export interface PackageJsonTestInput {
  /** The Veneer packages in devDependencies. */
  devDependencies: readonly string[]
  /** The field of the ember-source alias, and the range before the alias. */
  emberSource?: { field: string; before: string }
  /** `true` when package.json has the test:veneer script. */
  script: boolean
}

const PACKAGE_TEST_HEADER = [
  HEADER,
  '//',
  '// package.json must have the packages of Veneer.',
  `// Run: ${TEST_SCRIPT}`,
  "import assert from 'node:assert/strict'",
  "import { readFileSync } from 'node:fs'",
  "import { join } from 'node:path'",
  "import { test } from 'node:test'",
  '',
  "const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../..', 'package.json'), 'utf8'))",
  '',
]

/** The test of the Veneer packages in devDependencies. */
function devDependenciesCheck(names: readonly string[]): string[] {
  return [
    "test('package.json: the Veneer packages are dev dependencies', () => {",
    `  for (const name of [${names.map(quote).join(', ')}]) {`,
    '    assert.ok(pkg.devDependencies?.[name], `${name} is not in devDependencies`)',
    '  }',
    '})',
    '',
  ]
}

/** The test of the ember-source alias, with the range from before veneer adopt. */
function emberSourceCheck(emberSource: { field: string; before: string }): string[] {
  return [
    '// ember-source before veneer adopt. veneer eject gives it back.',
    `const emberSourceBefore = ${quote(emberSource.before)}`,
    '',
    "test('package.json: ember-source is the Veneer build of Ember', () => {",
    `  const range = pkg.${emberSource.field}?.['ember-source']`,
    '  assert.match(range, /^npm:@veneer-ts\\/ember-source@/, `ember-source was ${emberSourceBefore}`)',
    '})',
    '',
  ]
}

/** The test of the `test:veneer` script. */
function scriptCheck(): string[] {
  return [
    "test('package.json: the test:veneer script runs these tests', () => {",
    `  assert.equal(pkg.scripts?.['test:veneer'], ${quote(TEST_SCRIPT)})`,
    '})',
    '',
  ]
}

/** The test of package.json: the Veneer packages (and the ember-source alias) are there. */
export function packageJsonTest(input: PackageJsonTestInput): string {
  return [
    ...PACKAGE_TEST_HEADER,
    ...(input.devDependencies.length > 0 ? devDependenciesCheck(input.devDependencies) : []),
    ...(input.emberSource ? emberSourceCheck(input.emberSource) : []),
    ...(input.script ? scriptCheck() : []),
  ].join('\n')
}

/** The test of the Vite config: it imports veneerLiterals and has it in the plugins. */
export function viteTest({ file }: { file: string }): string {
  return [
    HEADER,
    '//',
    `// ${file} must run veneerLiterals(), the Vite plugin of the Veneer compiler.`,
    `// Run: ${TEST_SCRIPT}`,
    "import assert from 'node:assert/strict'",
    "import { readFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    "import { test } from 'node:test'",
    "import { veneerLiterals } from '@veneer-ts/compiler/vite'",
    '',
    `const config = readFileSync(join(import.meta.dirname, '${rootFrom(file)}', ${quote(file)}), 'utf8')`,
    '',
    `test(${quote(`${file} imports veneerLiterals from @veneer-ts/compiler/vite`)}, () => {`,
    '  assert.match(config, /import\\s*\\{[^}]*\\bveneerLiterals\\b[^}]*\\}\\s*from\\s*[\'"]@veneer-ts\\/compiler\\/vite[\'"]/)',
    '})',
    '',
    `test(${quote(`${file} has veneerLiterals() in the plugins`)}, () => {`,
    '  assert.match(config, /\\bplugins\\s*:\\s*\\[[\\s\\S]*?\\bveneerLiterals\\s*\\(/)',
    '})',
    '',
    "test('veneerLiterals() runs before the plugins that compile the templates', () => {",
    '  const plugin = veneerLiterals()',
    "  assert.equal(plugin.name, 'veneer:literals')",
    "  assert.equal(plugin.enforce, 'pre')",
    '})',
    '',
  ].join('\n')
}

/** `true` when the text is a test that `veneer adopt` wrote. */
export function isWrittenTest(text: string): boolean {
  return text.startsWith(MARKER)
}

export interface WrittenTest {
  file?: string
  original?: string
  changes?: Change[]
  emberSourceBefore?: string
}

const STRING = `("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*')`

/** Reads a JavaScript string in double or single quotes. */
function readString(literal: string): string {
  if (literal.startsWith('"')) return JSON.parse(literal) as string
  const inner = literal
    .slice(1, -1)
    .replace(/\\(.)|"/g, (match, escaped: string | undefined) =>
      escaped === "'" ? "'" : escaped !== undefined ? match : '\\"',
    )
  return JSON.parse(`"${inner}"`) as string
}

function readTemplateLiteral(text: string, start: number): string | undefined {
  const escapes: Record<string, string> = { '\\': '\\', '`': '`', $: '$', r: '\r' }
  let out = ''
  for (let i = start; i < text.length; i += 1) {
    const char = text[i]!
    if (char === '`') return out
    if (char === '\\') {
      const escaped = escapes[text[i + 1] ?? '']
      if (escaped === undefined) return undefined
      out += escaped
      i += 1
    } else {
      out += char
    }
  }
  return undefined
}

/** The file that a test checks. */
function testedFile(text: string): string | undefined {
  const file = new RegExp(`^const file = ${STRING}`, 'm').exec(text)
  if (file) return readString(file[1]!)
  if (/readFileSync\(join\(import\.meta\.dirname, '\.\.\/\.\.', 'package\.json'\)/.test(text)) {
    return 'package.json'
  }
  const config = new RegExp(
    `readFileSync\\(join\\(import\\.meta\\.dirname, ${STRING}, ${STRING}\\)`,
  ).exec(text)
  return config ? readString(config[2]!) : undefined
}

/** The changes of a test, at offsets of `original`. Gives `null` for a change at a bad line. */
function readChanges(text: string, original: string): Change[] | null {
  const starts = [0]
  for (let i = original.indexOf('\n'); i !== -1; i = original.indexOf('\n', i + 1))
    starts.push(i + 1)
  const changes: Change[] = []
  const change = new RegExp(
    `^\\s*\\{\\s*line:\\s*(\\d+),\\s*column:\\s*(\\d+),\\s*remove:\\s*${STRING},\\s*insert:\\s*${STRING},?\\s*\\},?\\s*$`,
    'gm',
  )
  for (let match = change.exec(text); match; match = change.exec(text)) {
    const lineStart = starts[Number(match[1]) - 1]
    if (lineStart === undefined) return null
    changes.push({
      offset: lineStart + Number(match[2]) - 1,
      remove: readString(match[3]!),
      insert: readString(match[4]!),
    })
  }
  return changes
}

/**
 * Reads the values of a test that `veneer adopt` wrote: the file, and the text and the changes
 * from before `veneer adopt`. Gives null for a file with no marker. A value that the reader does
 * not find is not in the result: `veneer eject` then does not use it.
 */
export function parseWrittenTest(text: string): WrittenTest | null {
  if (!isWrittenTest(text)) return null
  const result: WrittenTest = {}
  const file = testedFile(text)
  if (file !== undefined) result.file = file
  const before = new RegExp(`^const emberSourceBefore = ${STRING}`, 'm').exec(text)
  if (before) result.emberSourceBefore = readString(before[1]!)
  const marker = 'const original = `'
  const at = text.indexOf(marker)
  if (at === -1) return result
  const original = readTemplateLiteral(text, at + marker.length)
  if (original === undefined) return result
  result.original = original
  const changes = readChanges(text, original)
  if (changes !== null) result.changes = changes
  return result
}
