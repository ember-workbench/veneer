// `veneer adopt` and `veneer eject`. Each command makes a plan: the new text of each file, and
// the messages. `writePlan` writes it; `planDiff` shows it as a unified diff (`--dry-run`).
import {
  type Dirent,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { LiteralError, transformModule, type LiteralKind } from '@veneer-ts/compiler'
import { applyChanges, type Change } from './changes.js'
import { unifiedDiff } from './diff.js'
import { keysAt, removeProperty, setProperty } from './json.js'
import { rewriteModule, type ModuleResult } from './module.js'
import type { Helper, Kind } from './template.js'
import {
  atLeast,
  lowerBound,
  parseVersion,
  veneerAlias,
  veneerAliasVersion,
  type Version,
} from './version.js'
import {
  addVeneerLiterals,
  hasVeneerLiterals,
  removeVeneerLiterals,
  VITE_CONFIGS,
  ViteConfigError,
} from './vite.js'
import {
  isWrittenTest,
  packageJsonTest,
  parseWrittenTest,
  templateTest,
  TEST_SCRIPT,
  TESTS_FOLDER,
  testPath,
  viteTest,
  type WrittenTest,
} from './written-tests.js'

/** A part of the move to Veneer. */
export type Feature = 'literals' | 'strings' | 'vite' | 'service' | 'ember-source'

export const FEATURES: readonly Feature[] = [
  'literals',
  'strings',
  'vite',
  'service',
  'ember-source',
]

/** The features of `veneer adopt` with no `--features`. `ember-source` is never a default. */
export const DEFAULT_FEATURES: readonly Feature[] = ['literals', 'strings', 'vite', 'service']

/** The packages that `veneer adopt` adds to devDependencies. */
export const COMPILER_PACKAGE = '@veneer-ts/compiler'
export const EMBER_PACKAGE = '@veneer-ts/ember'

export interface FileChange {
  /** The path from the root of the app, with "/". */
  path: string
  /** `null` for a new file. */
  before: string | null
  /** `null` for a file that goes. */
  after: string | null
}

export interface Message {
  level: 'info' | 'warning' | 'error'
  text: string
}

export interface Plan {
  command: 'adopt' | 'eject'
  root: string
  changes: FileChange[]
  messages: Message[]
  /** `false` when a part of the command failed. The other parts are in the plan. */
  ok: boolean
}

/** A command line or an app that the codemod cannot use. */
export class UsageError extends Error {
  override name = 'UsageError'
}

export interface AdoptOptions {
  /** The folder of the app: it has the package.json of the app. */
  root: string
  features?: readonly Feature[]
  /** Writes a test for each file that changes. The default is `true`. */
  tests?: boolean
}

/** The version of the Veneer packages: the version of this package (the versions are fixed). */
function veneerVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string
  }
  return pkg.version
}

class PlanBuilder implements Plan {
  readonly changes: FileChange[] = []
  readonly messages: Message[] = []
  ok = true
  readonly command: 'adopt' | 'eject'
  readonly root: string

  constructor(command: 'adopt' | 'eject', root: string) {
    this.command = command
    this.root = root
  }

  info(text: string): void {
    this.messages.push({ level: 'info', text })
  }

  warn(text: string): void {
    this.messages.push({ level: 'warning', text })
  }

  error(text: string): void {
    this.messages.push({ level: 'error', text })
    this.ok = false
  }

  change(path: string, before: string | null, after: string | null): void {
    if (before !== after) this.changes.push({ path, before, after })
  }

  has(path: string): boolean {
    return this.changes.some(change => change.path === path)
  }
}

function read(root: string, path: string): string | null {
  const file = join(root, path)
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}

function readPackageJson(root: string): string {
  const text = read(root, 'package.json')
  if (text === null)
    throw new UsageError(`${root} has no package.json. Give the folder of the app.`)
  try {
    JSON.parse(text)
  } catch (error) {
    throw new UsageError(`package.json is not JSON: ${String(error)}`)
  }
  return text
}

interface PackageJson {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  scripts?: Record<string, string>
}

const parsePackage = (text: string) => JSON.parse(text) as PackageJson

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies'] as const

interface EmberSource {
  field: (typeof DEPENDENCY_FIELDS)[number]
  range: string
}

function emberSource(text: string): EmberSource | null {
  const pkg = parsePackage(text)
  for (const field of DEPENDENCY_FIELDS) {
    const range = pkg[field]?.['ember-source']
    if (typeof range === 'string') return { field, range }
  }
  return null
}

function installedEmberVersion(root: string): string | null {
  const text = read(root, 'node_modules/ember-source/package.json')
  if (text === null) return null
  const version = (JSON.parse(text) as { version?: unknown }).version
  return typeof version === 'string' ? version : null
}

const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', 'tmp', 'declarations'])

/** The path from the root, with "/". */
function relativePath(root: string, path: string): string {
  return relative(root, path).split(sep).join('/')
}

const TEMPLATE_FILE = /\.(hbs|gjs|gts)$/

/** The entries of a folder, in order of name. */
function sortedEntries(folder: string): Dirent[] {
  const entries = readdirSync(folder, { withFileTypes: true })
  return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** `true` for a folder that the search of templates enters. */
function entersFolder(entry: Dirent): boolean {
  return entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name) && !entry.name.startsWith('.')
}

/** The .hbs, .gjs and .gts files of the app, from the root, with "/", in order. */
function templateFiles(root: string): string[] {
  const files: string[] = []
  const walk = (folder: string) => {
    for (const entry of sortedEntries(folder)) {
      const path = join(folder, entry.name)
      if (entersFolder(entry)) walk(path)
      else if (entry.isFile() && TEMPLATE_FILE.test(entry.name)) {
        files.push(relativePath(root, path))
      }
    }
  }
  walk(root)
  return files
}

/** The tests that `veneer adopt` wrote, by path. */
function writtenTests(root: string): Map<string, string> {
  const found = new Map<string, string>()
  const folder = join(root, TESTS_FOLDER)
  if (!existsSync(folder)) return found
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) addWrittenTest(found, root, path)
    }
  }
  walk(folder)
  return found
}

function addWrittenTest(found: Map<string, string>, root: string, path: string): void {
  const text = readFileSync(path, 'utf8')
  if (isWrittenTest(text)) found.set(relativePath(root, path), text)
}

function findViteConfig(root: string): string | null {
  return VITE_CONFIGS.find(name => existsSync(join(root, name))) ?? null
}

/** What a step of `veneer adopt` reads and writes. */
interface AdoptContext {
  root: string
  plan: PlanBuilder
  features: ReadonlySet<Feature>
  writeTests: boolean
  /** The tests to write, by path. */
  tests: Map<string, string>
  /** The text of package.json before the command. */
  pkgText: string
  /** The tests that an earlier `veneer adopt` wrote, by path. */
  existingTests: ReadonlyMap<string, string>
  /** The alias of ember-source that the command writes, or `null`. */
  alias: EmberAlias | null
  /** The lowest version of ember-source after the command. */
  bound: Version | null
  /** `true` when ember-source has `array` and `hash` as keywords. */
  keywords: boolean
  /** `true` when the build of the app runs `veneerLiterals()`. */
  buildRunsPlugin: boolean
  /** `true` when the app needs the compiler package. */
  compilerNeeded: boolean
}

interface EmberAlias {
  field: string
  before: string
  after: string
}

function makeAdoptContext(options: AdoptOptions, plan: PlanBuilder): AdoptContext {
  const root = options.root
  return {
    root,
    plan,
    features: new Set(options.features ?? DEFAULT_FEATURES),
    writeTests: options.tests ?? true,
    tests: new Map<string, string>(),
    pkgText: readPackageJson(root),
    existingTests: writtenTests(root),
    alias: null,
    bound: null,
    keywords: false,
    buildRunsPlugin: false,
    compilerNeeded: false,
  }
}

/** Adds the test of a file. Gives `false` when the test cannot go there. */
function addTest(ctx: AdoptContext, file: string, text: string): boolean {
  const path = testPath(file)
  const existing = read(ctx.root, path)
  if (existing !== null && !isWrittenTest(existing)) {
    ctx.plan.error(`${path} is there, and veneer adopt did not write it. ${file} does not change.`)
    return false
  }
  ctx.tests.set(path, text)
  return true
}

/** `true` when ember-source has `array` and `hash` as keywords: from 7.1. */
function hasKeywords(bound: Version | null, installed: string | null): boolean {
  const installedVersion = installed === null ? null : parseVersion(installed)
  return (
    bound !== null &&
    atLeast(bound, 7, 1) &&
    (installedVersion === null || atLeast(installedVersion, 7, 1))
  )
}

/** The version of ember-source for the Veneer build. `null`, with an error, when it has none. */
function buildVersion(plan: PlanBuilder, range: string, installed: string | null): Version | null {
  const version = installed ?? lowerBound(range)?.text
  const parsed = version === undefined ? null : parseVersion(version)
  if (!parsed) {
    plan.error(
      `ember-source: the codemod cannot read a version from "${range}". Install the dependencies, then run veneer adopt again.`,
    )
    return null
  }
  if (!atLeast(parsed, 7, 4, 2)) {
    // ember-source/README.md: the Veneer patches apply to 7.4.2 and later.
    plan.error(
      `ember-source: Veneer has no build of ember-source ${parsed.text}. The Veneer patches apply to 7.4.2 and later.`,
    )
    return null
  }
  return parsed
}

/** The alias of the `ember-source` feature, or `null` when the dependency does not change. */
function planEmberSource(ctx: AdoptContext, ember: EmberSource | null): EmberAlias | null {
  const { plan, root } = ctx
  if (!ember) {
    plan.error('ember-source: package.json has no ember-source dependency.')
    return null
  }
  if (veneerAliasVersion(ember.range)) {
    plan.info(`ember-source: ${ember.range} is the Veneer build already.`)
    return null
  }
  const installed = installedEmberVersion(root)
  const parsed = buildVersion(plan, ember.range, installed)
  if (!parsed) return null
  if (!installed) {
    plan.info(
      `ember-source: the alias uses ${parsed.text}, the lowest version of "${ember.range}" (ember-source is not in node_modules).`,
    )
  }
  return { field: ember.field, before: ember.range, after: veneerAlias(parsed.text) }
}

/** The Vite config of the app. */
interface ViteConfig {
  file: string
  text: string
}

/** Adds the plugin to the Vite config, with its test. */
function addVitePlugin(ctx: AdoptContext, config: ViteConfig): void {
  const { plan } = ctx
  const { file, text } = config
  try {
    const after = addVeneerLiterals(text, file)
    if (after === text || !ctx.writeTests || addTest(ctx, file, viteTest({ file }))) {
      ctx.compilerNeeded = true
      ctx.buildRunsPlugin = true
      if (after !== text) {
        plan.change(file, text, after)
        plan.info(`vite: added veneerLiterals() to ${file}.`)
      }
    }
  } catch (error) {
    if (!(error instanceof ViteConfigError)) throw error
    plan.error(`vite: ${error.message}`)
    ctx.buildRunsPlugin = false
  }
}

/** The `vite` feature: the Veneer compiler runs only as a Vite plugin. */
function planVite(ctx: AdoptContext): void {
  const viteFile = findViteConfig(ctx.root)
  const viteText = viteFile === null ? null : read(ctx.root, viteFile)
  ctx.buildRunsPlugin = viteText !== null && hasVeneerLiterals(viteText)
  if (!ctx.features.has('vite')) return
  if (viteFile === null || viteText === null) {
    ctx.plan.error(
      `vite: the app has no ${VITE_CONFIGS.join(', ')}. The Veneer compiler runs only as a Vite plugin: move the app to Vite (Embroider) first.`,
    )
    return
  }
  addVitePlugin(ctx, { file: viteFile, text: viteText })
}

/** The helpers that the features `literals` and `strings` rewrite. */
function adoptHelpers(features: ReadonlySet<Feature>): Set<Kind> {
  return new Set<Kind>([
    ...(features.has('literals') ? (['array', 'hash'] as const) : []),
    ...(features.has('strings') ? (['concat'] as const) : []),
  ])
}

/** The error for templates that cannot change, because no build reads their literals. */
function noPluginError({ plan, features }: AdoptContext): void {
  const names = ['literals', 'strings'].filter(name => features.has(name as Feature)).join(' and ')
  plan.error(
    `${names}: the templates do not change, because the build of the app does not run veneerLiterals(). Add it to the Vite config (veneer adopt --features vite), then run veneer adopt again.`,
  )
}

/** The message about the imports of array and hash that stay. */
function keptImportsMessage({ plan, features, bound, keywords }: AdoptContext): void {
  if (keywords || !features.has('literals')) return
  if (!plan.changes.some(change => /\.g[jt]s$/.test(change.path))) return
  plan.info(
    `literals: the imports of array and hash from '@ember/helper' stay. ${bound ? `ember-source ${bound.text}` : 'This ember-source'} does not have them as keywords: they are keywords from ember-source 7.1.`,
  )
}

/** The templates. */
function planAdoptTemplates(ctx: AdoptContext): void {
  const { plan, features, keywords } = ctx
  const helpers = adoptHelpers(features)
  if (helpers.size === 0) return
  if (!ctx.buildRunsPlugin) return noPluginError(ctx)
  ctx.compilerNeeded = true
  rewriteTemplates(plan, ctx.root, {
    helpers,
    removeImports: keywords,
    addTest: ctx.writeTests ? (file, text) => addTest(ctx, file, text) : null,
  })
  keptImportsMessage(ctx)
}

/** The text of package.json with `name` in devDependencies, unless it is there already. */
function withDevDependency(pkgText: string, name: string): string {
  const pkg = parsePackage(pkgText)
  if (pkg.dependencies?.[name] !== undefined || pkg.devDependencies?.[name] !== undefined)
    return pkgText
  return setProperty(pkgText, ['devDependencies'], name, `^${veneerVersion()}`, {
    after: 'dependencies',
  })
}

/** The text of package.json with the `test:veneer` script, unless it has one already. */
function withTestScript(plan: PlanBuilder, pkgText: string): string {
  const script = parsePackage(pkgText).scripts?.['test:veneer']
  if (script === undefined) {
    return setProperty(pkgText, ['scripts'], 'test:veneer', TEST_SCRIPT)
  }
  if (script !== TEST_SCRIPT) {
    plan.warn(
      `package.json has a test:veneer script that is not "${TEST_SCRIPT}". The script does not change.`,
    )
  }
  return pkgText
}

/** The text of package.json after `veneer adopt`, with the `test:veneer` script. */
function adoptedPackageJson(ctx: AdoptContext): string {
  const { pkgText, alias } = ctx
  let pkgAfter = pkgText
  if (ctx.compilerNeeded) pkgAfter = withDevDependency(pkgAfter, COMPILER_PACKAGE)
  if (ctx.features.has('service')) pkgAfter = withDevDependency(pkgAfter, EMBER_PACKAGE)
  if (alias) pkgAfter = setProperty(pkgAfter, [alias.field], 'ember-source', alias.after)
  const hasTests = ctx.writeTests && (ctx.tests.size > 0 || pkgAfter !== pkgText)
  return hasTests ? withTestScript(ctx.plan, pkgAfter) : pkgAfter
}

/** The test of package.json. */
function addPackageTest(ctx: AdoptContext, pkgAfter: string): void {
  const final = parsePackage(pkgAfter)
  const aliasNow = emberSource(pkgAfter)
  const before =
    ctx.alias?.before ??
    parseWrittenTest(ctx.existingTests.get(testPath('package.json')) ?? '')?.emberSourceBefore
  addTest(
    ctx,
    'package.json',
    packageJsonTest({
      devDependencies: [COMPILER_PACKAGE, EMBER_PACKAGE].filter(
        name => final.devDependencies?.[name] !== undefined,
      ),
      ...(aliasNow && veneerAliasVersion(aliasNow.range) && before !== undefined
        ? { emberSource: { field: aliasNow.field, before } }
        : {}),
      script: final.scripts?.['test:veneer'] === TEST_SCRIPT,
    }),
  )
}

/** The messages about package.json. */
function packageMessages(ctx: AdoptContext, pkgAfter: string): void {
  const { plan, pkgText, alias } = ctx
  const added = [COMPILER_PACKAGE, EMBER_PACKAGE].filter(
    name =>
      parsePackage(pkgText).devDependencies?.[name] === undefined &&
      parsePackage(pkgAfter).devDependencies?.[name] !== undefined,
  )
  if (added.length > 0) plan.info(`package.json: added ${added.join(' and ')} to devDependencies.`)
  if (alias) {
    plan.info(
      `ember-source: "${alias.before}" became "${alias.after}". @veneer-ts/ember-source is not on npm yet: the install fails until Veneer is released.`,
    )
  }
}

/** Reads ember-source: the version decides if the imports of array and hash can go. */
function planEmber(ctx: AdoptContext): void {
  const ember = emberSource(ctx.pkgText)
  ctx.alias = ctx.features.has('ember-source') ? planEmberSource(ctx, ember) : null
  const emberRange = ctx.alias?.after ?? ember?.range ?? null
  ctx.bound = emberRange === null ? null : lowerBound(emberRange)
  ctx.keywords = hasKeywords(ctx.bound, installedEmberVersion(ctx.root))
}

/** Makes the plan of `veneer adopt`. Throws a `UsageError` when the folder has no package.json. */
export function planAdopt(options: AdoptOptions): Plan {
  const plan = new PlanBuilder('adopt', options.root)
  const ctx = makeAdoptContext(options, plan)

  planEmber(ctx)
  planVite(ctx)
  planAdoptTemplates(ctx)

  const pkgAfter = adoptedPackageJson(ctx)
  if (pkgAfter !== ctx.pkgText) {
    plan.change('package.json', ctx.pkgText, pkgAfter)
    if (ctx.writeTests) addPackageTest(ctx, pkgAfter)
    packageMessages(ctx, pkgAfter)
  }
  for (const [path, text] of ctx.tests) plan.change(path, read(ctx.root, path), text)
  return plan
}

interface TemplateOptions {
  helpers: ReadonlySet<Kind>
  removeImports: boolean
  /** Adds the test of a file, or null for no tests. Gives `false` when the test cannot go there. */
  addTest: ((file: string, text: string) => boolean) | null
}

/** The message for a rewritten file. */
function rewroteMessage(file: string, result: Extract<ModuleResult, { status: 'rewritten' }>) {
  const removed =
    result.removedImports.length > 0
      ? `, and removed the import of ${result.removedImports.join(' and ')}`
      : ''
  return `${file}: rewrote ${result.rewritten} ${result.rewritten === 1 ? 'call' : 'calls'}${removed}.`
}

/** The rewrite of one template file. */
function rewriteTemplateFile(
  plan: PlanBuilder,
  file: string,
  options: TemplateOptions & { source: string },
) {
  const { source } = options
  const result = rewriteModule(source, file, {
    helpers: options.helpers,
    removeImports: options.removeImports,
  })
  if (result.status === 'error') return plan.error(`${file}: ${result.message}`)
  if (result.status === 'has-literals') {
    return plan.info(
      `${file}: not changed. It has a Veneer ${SYNTAX[result.kind]} at line ${result.line}, column ${result.column} already.`,
    )
  }
  for (const skip of result.skipped) {
    plan.warn(`${file}:${skip.line}:${skip.column}: ${skip.call} stays: ${skip.reason}.`)
  }
  if (result.status === 'unchanged') return
  const test = templateTest({ file, original: source, changes: result.changes })
  if (options.addTest && !options.addTest(file, test)) return
  plan.change(file, source, result.code)
  plan.info(rewroteMessage(file, result))
}

function rewriteTemplates(plan: PlanBuilder, root: string, options: TemplateOptions): void {
  for (const file of templateFiles(root)) {
    const source = readFileSync(join(root, file), 'utf8')
    rewriteTemplateFile(plan, file, { ...options, source })
  }
}

/** The name of each kind of Veneer syntax in a template. */
const SYNTAX: Readonly<Record<LiteralKind, string>> = {
  array: 'array literal',
  hash: 'hash literal',
  template: 'template string',
  private: 'private name (this.#name)',
}

/** What eject writes in place of a literal. */
const HELPER_CALLS = 'a helper call ((array), (hash) or (concat))'

export interface EjectOptions {
  root: string
}

/** The records of the tests that `veneer adopt` wrote, by the file that each one tests. */
function writtenRecords(tests: ReadonlyMap<string, string>): Map<string, WrittenTest> {
  const records = new Map<string, WrittenTest>()
  for (const text of tests.values()) {
    const record = parseWrittenTest(text)
    if (record?.file !== undefined) records.set(record.file, record)
  }
  return records
}

/**
 * `true` when ember-source has `array` and `hash` as keywords after eject. The range is the
 * range from before veneer adopt, in place of the Veneer build.
 * ember-source 7.1 and later has them as keywords in strict mode (CHANGELOG of
 * v7.1.0: https://github.com/emberjs/ember.js/blob/v7.4.2/CHANGELOG.md). An older version
 * needs the import of the helpers that eject writes.
 */
function ejectKeywords(root: string, pkgText: string, records: Map<string, WrittenTest>): boolean {
  const ember = emberSource(pkgText)
  const aliasVersion = ember ? veneerAliasVersion(ember.range) : null
  const rangeAfter = aliasVersion
    ? (records.get('package.json')?.emberSourceBefore ?? aliasVersion)
    : (ember?.range ?? null)
  const bound = rangeAfter === null ? null : lowerBound(rangeAfter)
  return hasKeywords(bound, aliasVersion ? null : installedEmberVersion(root))
}

/** The Veneer build of a template file, and the kinds of Veneer syntax in it. */
function veneerBuild(
  source: string,
  file: string,
  keywords: boolean,
): { code: string; kinds: Set<LiteralKind> } | null {
  const result = transformModule(source, file, { importHelpers: !keywords })
  if (!result.changed) return null
  return { code: result.code, kinds: new Set(result.literals.map(literal => literal.kind)) }
}

/** A template file that eject changed. */
interface EjectedFile {
  file: string
  /** The kinds of Veneer syntax in the file. */
  kinds: ReadonlySet<LiteralKind>
  record: WrittenTest | undefined
  /** The text that eject writes. */
  after: string
}

/** The messages about the helper calls that eject wrote. */
function ejectHelperMessages(plan: PlanBuilder, ejected: EjectedFile): void {
  const { file, kinds, record, after } = ejected
  const literals = [...kinds].some(kind => kind !== 'private')
  if (record?.original === undefined) {
    if (literals) plan.info(`${file}: wrote ${HELPER_CALLS} in place of each literal.`)
  } else if (after === record.original) {
    plan.info(`${file}: gave back the text from before veneer adopt.`)
  } else {
    plan.info(
      `${file}: changed after veneer adopt. Eject wrote ${HELPER_CALLS} in place of each literal.`,
    )
    if (record.changes?.some(change => change.remove !== '')) {
      plan.info(
        `${file}: the import of array or hash from '@ember/helper' does not come back. ember-source 7.1 and later does not need it.`,
      )
    }
  }
}

/** The messages about the accessors that eject wrote for private names. */
function ejectPrivateMessages(plan: PlanBuilder, file: string): void {
  plan.info(
    `${file}: wrote an accessor function for each private name in a template (this.#name), and set it in a static block of the class.`,
  )
  if (file.endsWith('.gts')) {
    plan.warn(
      `${file}: the accessor of a private name has the type any. Glint does not check the value that the template reads.`,
    )
  }
}

/** The messages about a template file that eject changed. */
function ejectMessages(plan: PlanBuilder, ejected: EjectedFile): void {
  ejectHelperMessages(plan, ejected)
  if (ejected.kinds.has('private')) ejectPrivateMessages(plan, ejected.file)
}

/** What eject reads: the plan, the app and the tests that adopt wrote. */
interface EjectContext {
  plan: PlanBuilder
  root: string
  records: Map<string, WrittenTest>
  /** `true` when array and hash are keywords after eject. */
  keywords: boolean
}

/** The eject of each template file. */
function ejectTemplates(ctx: EjectContext): void {
  const { plan, root, records, keywords } = ctx
  for (const file of templateFiles(root)) {
    const source = readFileSync(join(root, file), 'utf8')
    let build: { code: string; kinds: Set<LiteralKind> } | null
    try {
      build = veneerBuild(source, file, keywords)
    } catch (error) {
      const message = error instanceof LiteralError ? error.message : String(error)
      plan.error(`${file}: the Veneer compiler stops at this file: ${message}`)
      continue
    }
    if (build === null) continue
    const record = records.get(file)
    const after = restore(build.code, record)
    plan.change(file, source, after)
    ejectMessages(plan, { file, kinds: build.kinds, record, after })
  }
}

/** Removes the plugin from the Vite config. */
function ejectVite(plan: PlanBuilder, root: string): void {
  const viteFile = findViteConfig(root)
  const viteText = viteFile === null ? null : read(root, viteFile)
  if (viteFile === null || viteText === null) return
  try {
    const after = removeVeneerLiterals(viteText, viteFile)
    if (after !== viteText) {
      plan.change(viteFile, viteText, after)
      plan.info(`vite: removed veneerLiterals() from ${viteFile}.`)
    }
  } catch (error) {
    if (!(error instanceof ViteConfigError)) throw error
    plan.error(`vite: ${error.message}`)
  }
}

/** The text of package.json without the Veneer packages and the `test:veneer` script. */
function withoutVeneerPackages(plan: PlanBuilder, pkgText: string): string {
  let pkgAfter = pkgText
  for (const field of DEPENDENCY_FIELDS) {
    for (const name of [COMPILER_PACKAGE, EMBER_PACKAGE]) {
      pkgAfter = removeProperty(pkgAfter, [field], name)
    }
  }
  const script = parsePackage(pkgAfter).scripts?.['test:veneer']
  if (script === TEST_SCRIPT) return removeProperty(pkgAfter, ['scripts'], 'test:veneer')
  if (script !== undefined)
    plan.warn(
      'package.json: the test:veneer script is not the one that veneer adopt wrote. It stays.',
    )
  return pkgAfter
}

/** The text of package.json with the range of ember-source from before veneer adopt. */
function withEmberSourceBefore(
  plan: PlanBuilder,
  pkgText: string,
  records: Map<string, WrittenTest>,
): string {
  const emberNow = emberSource(pkgText)
  const aliasNow = emberNow ? veneerAliasVersion(emberNow.range) : null
  if (!emberNow || !aliasNow) return pkgText
  const before = records.get('package.json')?.emberSourceBefore
  const pkgAfter = setProperty(pkgText, [emberNow.field], 'ember-source', before ?? aliasNow)
  if (before !== undefined) {
    plan.info(`ember-source: "${emberNow.range}" became "${before}" again.`)
  } else {
    plan.warn(
      `ember-source: the range from before veneer adopt is not known (${testPath('package.json')} is not there). ember-source is ${aliasNow} now: change the range if necessary.`,
    )
  }
  return pkgAfter
}

/** The text of package.json without an object that eject made empty, as veneer adopt added it. */
function withoutEmptied(pkgAfter: string, pkgText: string): string {
  let result = pkgAfter
  for (const field of ['devDependencies', 'scripts']) {
    const keys = keysAt(result, [field])
    if (keys?.length === 0 && (keysAt(pkgText, [field])?.length ?? 0) > 0) {
      result = removeProperty(result, [], field)
    }
  }
  return result
}

/** Makes the plan of `veneer eject`. Throws a `UsageError` when the folder has no package.json. */
export function planEject(options: EjectOptions): Plan {
  const root = options.root
  const plan = new PlanBuilder('eject', root)
  const pkgText = readPackageJson(root)
  const tests = writtenTests(root)
  const records = writtenRecords(tests)

  const keywords = ejectKeywords(root, pkgText, records)
  ejectTemplates({ plan, root, records, keywords })
  ejectVite(plan, root)

  const pkgAfter = withoutEmptied(
    withEmberSourceBefore(plan, withoutVeneerPackages(plan, pkgText), records),
    pkgText,
  )
  if (pkgAfter !== pkgText) {
    plan.change('package.json', pkgText, pkgAfter)
    plan.info('package.json: removed the Veneer packages.')
  }

  for (const [path, text] of tests) plan.change(path, text, null)
  if (tests.size > 0)
    plan.info(`removed ${tests.size} ${tests.size === 1 ? 'test' : 'tests'} from ${TESTS_FOLDER}.`)
  return plan
}

/**
 * The text that eject writes for a template file: the file from before `veneer adopt` when its
 * Veneer build is still the build that the test of the file expects, else the Veneer build.
 */
function restore(build: string, record: WrittenTest | undefined): string {
  if (record?.original === undefined) return build
  try {
    if (build === applyChanges(record.original, record.changes ?? ([] as Change[])))
      return record.original
  } catch {
    return build
  }
  return build
}

/** Removes the folder and each folder above it in the root, while they are empty. */
function removeEmptyFolders(root: string, start: string): void {
  for (
    let folder = start;
    folder.startsWith(root + sep) && folder !== root;
    folder = dirname(folder)
  ) {
    if (!existsSync(folder) || readdirSync(folder).length > 0) break
    rmdirSync(folder)
  }
}

/** Writes the plan to the app. A file that goes, goes with each folder that it leaves empty. */
export function writePlan(plan: Plan): void {
  const root = resolve(plan.root)
  const emptied = new Set<string>()
  for (const change of plan.changes) {
    const file = join(root, change.path)
    if (change.after === null) {
      rmSync(file, { force: true })
      emptied.add(dirname(file))
    } else {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, change.after)
    }
  }
  for (const folder of emptied) removeEmptyFolders(root, folder)
}

/** The unified diff of each change of the plan. */
export function planDiff(plan: Plan): string {
  return plan.changes.map(change => unifiedDiff(change.path, change.before, change.after)).join('')
}

export type { Helper }
