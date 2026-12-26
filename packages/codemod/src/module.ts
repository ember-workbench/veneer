// The rewrite of one file: a .hbs template, or a .gjs or .gts module with <template> tags.
import { Preprocessor } from 'content-tag'
import { LiteralError, transformModule, type LiteralKind } from '@veneer-ts/compiler'
import { applyChanges, applyEdits, type Change, type Edit } from './changes.js'
import { codeOnly, namedImports, occurrences, removeSpecifiers } from './script.js'
import {
  HELPERS,
  locator,
  rewriteTemplate,
  TemplateParseError,
  type Helper,
  type Kind,
  type Skipped,
  type TemplateResult,
} from './template.js'

export interface ModuleOptions {
  /** The helpers to rewrite. The default is `array` and `hash`. */
  helpers?: ReadonlySet<Kind>
  /**
   * Removes `array` and `hash` from an import from '@ember/helper' when no use of the helper
   * stays. Set it only for ember-source 7.1 and later: in these versions `array` and `hash` are
   * keywords in strict mode (ember.js #21334 and #21336, CHANGELOG of v7.1.0:
   * https://github.com/emberjs/ember.js/blob/v7.4.2/CHANGELOG.md, and
   * node_modules/ember-source/dist/dev/packages/@ember/template-compiler/lib/plugins/
   * auto-import-builtins.js). The default is `false`.
   */
  removeImports?: boolean
}

export type ModuleResult =
  | {
      status: 'rewritten'
      code: string
      /** The number of calls that changed. */
      rewritten: number
      /**
       * The differences between the source and the Veneer build of `code`, at offsets of the
       * source. The test that `veneer adopt` writes for the file applies them.
       */
      changes: Change[]
      skipped: Skipped[]
      /** The helpers with an import from '@ember/helper' that the rewrite removed. */
      removedImports: Helper[]
    }
  | { status: 'unchanged'; skipped: Skipped[] }
  /**
   * The Veneer build changes the file already: it has Veneer syntax at this place (a literal, a
   * template string or a private name).
   */
  | { status: 'has-literals'; kind: LiteralKind; line: number; column: number }
  | { status: 'error'; message: string }

let preprocessor: Preprocessor | undefined

/** The result for a file that the Veneer build changes already, or `null`. */
function hasVeneerSyntax(source: string, filename: string): ModuleResult | null {
  try {
    const before = transformModule(source, filename)
    if (!before.changed) return null
    const first = before.literals[0] ?? { kind: 'array', line: 1, column: 1 }
    return { status: 'has-literals', kind: first.kind, line: first.line, column: first.column }
  } catch (error) {
    // A LiteralError, or a module that content-tag cannot parse.
    const message = error instanceof LiteralError ? error.message : String(error)
    return { status: 'error', message: `the Veneer compiler stops at this file: ${message}` }
  }
}

/** The check of the test that `veneer adopt` writes, before the file changes. */
function checkBuild(
  source: string,
  filename: string,
  result: Extract<ModuleResult, { status: 'rewritten' }>,
): ModuleResult {
  let build: string
  try {
    build = transformModule(result.code, filename).code
  } catch (error) {
    return { status: 'error', message: `the Veneer build of the rewrite fails: ${String(error)}` }
  }
  if (build !== applyChanges(source, result.changes)) {
    return { status: 'error', message: 'the Veneer build of the rewrite is not the source' }
  }
  return result
}

/** Rewrites the `(array)` and `(hash)` calls of a template file. */
export function rewriteModule(
  source: string,
  filename: string,
  options: ModuleOptions = {},
): ModuleResult {
  const kind = /\.(hbs|gjs|gts)$/.exec(filename)?.[1]
  if (!kind) return { status: 'unchanged', skipped: [] }
  const existing = hasVeneerSyntax(source, filename)
  if (existing) return existing
  const result =
    kind === 'hbs' ? rewriteHbs(source, options) : rewriteStrict(source, filename, options)
  return result.status === 'rewritten' ? checkBuild(source, filename, result) : result
}

function rewriteHbs(source: string, options: ModuleOptions): ModuleResult {
  let template
  try {
    template = rewriteTemplate(source, { helpers: options.helpers ?? new Set(HELPERS) })
  } catch (error) {
    if (error instanceof TemplateParseError) {
      return { status: 'error', message: `Glimmer cannot parse the template: ${error.message}` }
    }
    throw error
  }
  if (template.rewritten === 0) return { status: 'unchanged', skipped: template.skipped }
  return {
    status: 'rewritten',
    code: template.code,
    rewritten: template.rewritten,
    changes: template.padding.map(offset => ({ offset, remove: '', insert: ' ' })),
    skipped: template.skipped,
    removedImports: [],
  }
}

type Parsed = ReturnType<Preprocessor['parse']>
type HelperImport = ReturnType<typeof namedImports>[number]

/** The JavaScript of the module, with spaces in place of each <template>. */
function scriptOf(source: string, parsed: Parsed): string {
  let script = source
  for (const { range } of parsed) {
    const start = range.startUtf16Codepoint
    const end = range.endUtf16Codepoint
    script =
      script.slice(0, start) + source.slice(start, end).replace(/[^\n]/g, ' ') + script.slice(end)
  }
  return script
}

/** What the JavaScript of a module says about the helpers. */
interface HelperScope {
  helperImports: HelperImport[]
  /** The helpers that the module imports from '@ember/helper' with their own name. */
  imported: Set<Kind>
  /** The number of uses of each helper in the JavaScript, without its import. */
  usesInScript: Map<Helper, number>
  /** The names that the module binds to a different value, or has no import for. */
  shadowed: Set<string>
}

/** The helpers that the module imports with their own name, and the offsets of their specifiers. */
function importedHelpers(helperImports: readonly HelperImport[]) {
  const imported = new Set<Kind>()
  const starts = new Set<number>()
  for (const specifier of helperImports.flatMap(statement => statement.specifiers)) {
    const name = specifier.text
    if (name === 'array' || name === 'hash' || name === 'concat') {
      imported.add(name)
      starts.add(specifier.start)
    }
  }
  return { imported, starts }
}

function helperScope(source: string, script: string): HelperScope {
  const code = codeOnly(script)
  const helperImports = namedImports(source, code).filter(
    statement => statement.from === '@ember/helper',
  )
  // A helper that the module imports from '@ember/helper' with its own name is the helper. Any
  // other use of the name in the JavaScript can bind it to a different value.
  const { imported, starts } = importedHelpers(helperImports)
  const usesInScript = new Map<Helper, number>()
  const shadowed = new Set<string>()
  for (const helper of HELPERS) {
    const uses = occurrences(code, helper).filter(offset => !starts.has(offset)).length
    usesInScript.set(helper, uses)
    if (!imported.has(helper) && uses > 0) shadowed.add(helper)
  }
  // ember-source 7.4.2 has no concat keyword in strict mode, so a template string needs the
  // import of concat. The Veneer compiler adds the import when the module does not have it,
  // and the Veneer build is then not the source. A concat call changes only with the import, and
  // the import stays.
  if (!imported.has('concat')) shadowed.add('concat')
  return { helperImports, imported, usesInScript, shadowed }
}

/** The rewrite of the <template> tags of a module. */
interface TagsRewrite {
  edits: Edit[]
  changes: Change[]
  skipped: Skipped[]
  /** The paths that start with a helper name and stay, in all the templates. */
  references: Record<Helper, number>
  rewrittenByHelper: Record<Helper, number>
  rewritten: number
}

/** The skipped call, with its line and column in the module. */
function skippedInModule(skip: Skipped, at: { line: number; column: number }): Skipped {
  return {
    ...skip,
    line: at.line + skip.line - 1,
    column: skip.line === 1 ? at.column + skip.column - 1 : skip.column,
  }
}

/** Adds the result of one template to the rewrite of the module. */
function addTemplate(
  tags: TagsRewrite,
  at: { start: number; end: number },
  template: TemplateResult,
): void {
  for (const helper of HELPERS) tags.references[helper] += template.references[helper]
  if (template.rewritten === 0) return
  tags.rewritten += template.rewritten
  for (const helper of HELPERS) tags.rewrittenByHelper[helper] += template.rewrittenBy[helper]
  tags.edits.push({ start: at.start, end: at.end, text: template.code })
  for (const offset of template.padding) {
    tags.changes.push({ offset: at.start + offset, remove: '', insert: ' ' })
  }
}

/** Rewrites each <template> tag. Gives an error result when Glimmer cannot parse a template. */
function rewriteTags(
  module: { source: string; parsed: Parsed },
  options: ModuleOptions,
  shadowed: ReadonlySet<string>,
): TagsRewrite | ModuleResult {
  const { source, parsed } = module
  const position = locator(source)
  const tags: TagsRewrite = {
    edits: [],
    changes: [],
    skipped: [],
    references: { array: 0, hash: 0 },
    rewrittenByHelper: { array: 0, hash: 0 },
    rewritten: 0,
  }
  for (const { contentRange } of parsed) {
    const range = { start: contentRange.startUtf16Codepoint, end: contentRange.endUtf16Codepoint }
    const at = position(range.start)
    let template
    try {
      template = rewriteTemplate(source.slice(range.start, range.end), {
        helpers: options.helpers ?? new Set(HELPERS),
        shadowed,
      })
    } catch (error) {
      if (!(error instanceof TemplateParseError)) throw error
      return {
        status: 'error',
        message: `Glimmer cannot parse the template at line ${at.line}: ${error.message}`,
      }
    }
    tags.skipped.push(...template.skipped.map(skip => skippedInModule(skip, at)))
    addTemplate(tags, range, template)
  }
  return tags
}

/** The helpers with an import that no use needs after the rewrite. */
function unusedHelpers(scope: HelperScope, tags: TagsRewrite): Set<Helper> {
  return new Set<Helper>(
    HELPERS.filter(
      helper =>
        scope.imported.has(helper) &&
        tags.rewrittenByHelper[helper] > 0 &&
        tags.references[helper] === 0 &&
        scope.usesInScript.get(helper) === 0,
    ),
  )
}

/** Adds the edits of an import to the rewrite of the module. */
function addImportEdits(source: string, tags: TagsRewrite, edits: readonly Edit[]): void {
  for (const edit of edits) {
    tags.edits.push(edit)
    tags.changes.push({
      offset: edit.start,
      remove: source.slice(edit.start, edit.end),
      insert: edit.text,
    })
  }
}

/** Removes the imports of the helpers that no use needs. Gives the helpers that went. */
function removeHelperImports(source: string, scope: HelperScope, tags: TagsRewrite): Helper[] {
  const remove = unusedHelpers(scope, tags)
  const removed = new Set<Helper>()
  for (const statement of scope.helperImports) {
    const importEdits = removeSpecifiers(source, statement, remove)
    if (!importEdits) continue
    addImportEdits(source, tags, importEdits)
    for (const { text } of statement.specifiers) {
      if ((text === 'array' || text === 'hash') && remove.has(text)) removed.add(text)
    }
  }
  return HELPERS.filter(helper => removed.has(helper))
}

function rewriteStrict(source: string, filename: string, options: ModuleOptions): ModuleResult {
  let parsed
  try {
    preprocessor ??= new Preprocessor()
    parsed = preprocessor.parse(source, { filename })
  } catch (error) {
    return { status: 'error', message: `content-tag cannot parse the module: ${String(error)}` }
  }
  if (parsed.length === 0) return { status: 'unchanged', skipped: [] }
  const scope = helperScope(source, scriptOf(source, parsed))
  const tags = rewriteTags({ source, parsed }, options, scope.shadowed)
  if ('status' in tags) return tags
  if (tags.rewritten === 0) return { status: 'unchanged', skipped: tags.skipped }
  const removedImports = options.removeImports ? removeHelperImports(source, scope, tags) : []
  return {
    status: 'rewritten',
    code: applyEdits(source, tags.edits),
    rewritten: tags.rewritten,
    changes: tags.changes.sort((a, b) => a.offset - b.offset),
    skipped: tags.skipped.sort((a, b) => a.line - b.line || a.column - b.column),
    removedImports,
  }
}
