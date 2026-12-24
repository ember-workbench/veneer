#!/usr/bin/env node
// veneer <adopt|eject> [path] [--features <list>] [--no-tests] [--dry-run]
// veneer manifest <module> [--runtime host|js] --out <file>
// veneer functions <manifest> --out <file> [--check]
// veneer add [items...] [options]
// veneer list
//
// `adopt` moves an Ember app to Veneer and writes a test for each file that it changes. `eject`
// moves the app back to stock Ember. `manifest` writes the manifest of the server functions of
// a Node host. `functions` writes the typed module of the server functions for the Ember app.
// `add` copies the source of a Veneer item into the app, and `list` shows the items.
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  DEFAULT_FEATURES,
  FEATURES,
  planAdopt,
  planDiff,
  planEject,
  UsageError,
  writePlan,
  type Feature,
  type Message,
  type Plan,
} from './app.js'
import { writeFunctionsModule } from './functions.js'
import { writeFunctionManifest } from './manifest.js'
import { TEST_SCRIPT } from './written-tests.js'

/** The copy engine (lib/copy.mjs): the same file in each Ember Workbench library. */
interface CopyEngine {
  run(argv: string[]): Promise<number>
}

// `add`, `list` and the version go to the copy engine, with its own flags. The engine is not in
// the bundle: it reads registry/ next to lib/, which the build of this package writes.
const argv = process.argv.slice(2)
if (['add', 'list', '--version', '-v'].includes(argv[0] ?? '')) {
  const engine = new URL('../lib/copy.mjs', import.meta.url).href
  let code = 1
  try {
    const { run } = (await import(engine)) as CopyEngine
    code = await run(argv)
  } catch (error) {
    console.error(`veneer: ${error instanceof Error ? error.message : String(error)}`)
  }
  // Exit after the output is written: a pipe can take it later than the write call.
  await new Promise(done => process.stdout.write('', done))
  process.exit(code)
}

const usage = `usage: veneer adopt [path] [--features <list>] [--no-tests] [--dry-run]
       veneer eject [path] [--dry-run]
       veneer manifest <module> [--runtime host|js] --out <file>
       veneer functions <manifest> --out <file> [--check]
       veneer add [items...] [options]
       veneer list
       veneer --version

  adopt         Move the Ember app in path (default: the current folder) to Veneer. For each
                file that changes, write a test in tests/veneer/ that shows that the change is
                safe. Run the tests with: npm run test:veneer
  eject         Move the app back to stock Ember. Remove the tests that adopt wrote.
  manifest      Write the manifest of the server functions of a Node host: each export of
                the module that serverFunction of @veneer-ts/ssr made. The JSON Schema comes
                from ~standard.jsonSchema of each schema (Zod 4.2+, Valibot, ArkType).
  functions     Write the typed module of the server functions for the Ember app, from the
                manifest that the host wrote: one export for each function, with the types
                of its args and of its value. The app imports it, for example from
                app/server-functions.ts.
  add           Copy the source of a Veneer item into the app (default: app/veneer), and
                record each file in veneer.json. Run add again to update a copy. add does not
                overwrite a copy that you changed without a question. veneer add --help shows
                the options.
  list          Show the items that add can copy.

  --features    adopt: the parts of Veneer, with commas (default: ${DEFAULT_FEATURES.join(',')}):
                  literals      (array a b) becomes [a, b], (hash k=v) becomes { k: v }
                  strings       (concat "a" b) becomes \`a\${b}\`
                  vite          add veneerLiterals() to the plugins of the Vite config
                  service       add @veneer-ts/ember (the veneer service)
                  ember-source  use the Veneer build of ember-source (never a default)
  --no-tests    adopt: write no tests.
  --dry-run     Show a diff of each change. Write no file.
  --runtime     manifest: the runtime of each function. host (the default): the host runs it.
                js: the render sidecar runs it for a Ruby, Python or PHP host.
  --out         manifest: the file of the manifest, for example server-functions.json.
                functions: the file of the module, for example app/server-functions.ts.
  --check       functions: write nothing. Exit 1 when the module is missing or is not the
                module of the manifest.

Veneer is not released. The @veneer-ts packages are not on npm yet.`

function stop(message: string): never {
  console.error(`veneer: ${message}`)
  console.error(usage)
  process.exit(2)
}

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      allowNegative: true,
      options: {
        features: { type: 'string' },
        tests: { type: 'boolean', default: true },
        'dry-run': { type: 'boolean', default: false },
        out: { type: 'string' },
        runtime: { type: 'string' },
        check: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    })
  } catch (error) {
    return stop(error instanceof Error ? error.message : String(error))
  }
}

function features(list: string | undefined): Feature[] | undefined {
  if (list === undefined) return undefined
  const names = list
    .split(',')
    .map(name => name.trim())
    .filter(name => name !== '')
  const unknown = names.filter(name => !(FEATURES as readonly string[]).includes(name))
  if (unknown.length > 0)
    stop(`unknown feature "${unknown.join('", "')}". The features are ${FEATURES.join(', ')}.`)
  if (names.length === 0) stop('give one or more features')
  return FEATURES.filter(feature => names.includes(feature))
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

const plural = (count: number, word: string) => `${count} ${count === 1 ? word : `${word}s`}`

/** The first line of the report. */
function headline(plan: Plan, dryRun: boolean, files: number, tests: number): string {
  const verb = dryRun ? 'would change' : 'changed'
  if (!plan.ok && !dryRun)
    return `veneer ${plan.command}: changed no file, because of the errors below.`
  if (plan.command === 'adopt') {
    return `veneer adopt: ${verb} ${plural(files, 'file')}, and ${dryRun ? 'would write' : 'wrote'} ${plural(tests, 'test')}.`
  }
  return `veneer eject: ${verb} ${plural(files, 'file')}, and ${dryRun ? 'would remove' : 'removed'} ${plural(tests, 'test')}.`
}

/** The steps after a change, for the report. */
function nextSteps(command: Plan['command'], tests: number): string[] {
  const install = '  1. Install the dependencies (npm install, pnpm install or yarn).'
  if (command === 'eject') return [install, '  2. Build the app and run its tests.']
  return [
    install,
    ...(tests > 0
      ? [`  2. Run the tests that veneer adopt wrote: npm run test:veneer (${TEST_SCRIPT}).`]
      : []),
    `  ${tests > 0 ? 3 : 2}. Build the app and run its tests.`,
  ]
}

/** Prints a message of the plan: a warning and an error go to stderr. */
function printMessage(message: Message): void {
  const prefix = message.level === 'info' ? '  ' : `  ${message.level}: `
  ;(message.level === 'info' ? console.log : console.error)(`${prefix}${message.text}`)
}

const FIX_ERRORS = {
  adopt:
    'Fix the errors, or give --features with only the features that can change the app (veneer --help shows them).',
  eject: 'Fix the errors, then run veneer eject again.',
}

function report(plan: Plan, dryRun: boolean): void {
  const tests = plan.changes.filter(change => change.path.startsWith('tests/veneer/')).length
  console.log(headline(plan, dryRun, plan.changes.length - tests, tests))
  for (const message of plan.messages) printMessage(message)
  if (!plan.ok) console.error(FIX_ERRORS[plan.command])
  if (dryRun || !plan.ok || plan.changes.length === 0) return
  console.log('')
  console.log('Next steps:')
  for (const line of nextSteps(plan.command, tests)) console.log(line)
  console.log('Veneer is not released. The @veneer-ts packages are not on npm yet.')
}

const { values, positionals } = parse()
if (values.help) {
  console.log(usage)
  process.exit(0)
}
/** The one argument of a command. */
function oneArgument(message: string): string {
  const [, argument, ...more] = positionals
  if (argument === undefined || more.length > 0) stop(message)
  return argument
}

async function manifest(): Promise<never> {
  const modulePath = oneArgument('manifest needs one module')
  if (values.out === undefined) stop('manifest needs --out <file>')
  const runtime = values.runtime ?? 'host'
  if (runtime !== 'host' && runtime !== 'js') stop(`--runtime must be host or js, not ${runtime}`)
  try {
    const names = await writeFunctionManifest(modulePath, values.out, runtime)
    console.log(
      `veneer manifest: wrote ${plural(names.length, 'function')} to ${values.out}: ${names.join(', ')}`,
    )
    process.exit(0)
  } catch (error) {
    console.error(`veneer manifest: ${errorText(error)}`)
    process.exit(1)
  }
}

/** The line that `veneer functions` prints for the state of the module. */
function functionsLine(state: string, names: string[], out: string, again: string): string {
  if (state === 'written') {
    return `veneer functions: wrote ${plural(names.length, 'function')} to ${out}: ${names.join(', ')}`
  }
  if (state === 'current') return `veneer functions: ${out} is current`
  return `veneer functions: ${out} is ${state === 'missing' ? 'missing' : 'not current'}. ${again}`
}

function functions(): never {
  const manifestPath = oneArgument('functions needs one manifest')
  const out = values.out ?? stop('functions needs --out <file>')
  const again = `Run: veneer functions ${manifestPath} --out ${out}`
  try {
    const { names, state } = writeFunctionsModule(manifestPath, out, values.check)
    const ok = state === 'written' || state === 'current'
    ;(ok ? console.log : console.error)(functionsLine(state, names, out, again))
    process.exit(ok ? 0 : 1)
  } catch (error) {
    console.error(`veneer functions: ${manifestPath}: ${errorText(error)}`)
    process.exit(1)
  }
}

const [command, path = '.', ...rest] = positionals
if (command !== 'functions' && values.check) stop('only functions has --check')
if (command === 'manifest' || command === 'functions') {
  if (values['dry-run']) stop('only adopt and eject have --dry-run')
  if (values.features !== undefined || !values.tests) {
    stop('only adopt has --features and --no-tests')
  }
}
if (command !== 'manifest' && values.runtime !== undefined) stop('only manifest has --runtime')
if (command === 'manifest') await manifest()
if (command === 'functions') functions()
if (command !== 'adopt' && command !== 'eject') stop(`unknown command "${command ?? ''}"`)
if (values.out !== undefined) stop('only manifest and functions have --out')
if (rest.length > 0) stop(`one path only, not "${rest.join(' ')}"`)
if (command === 'eject' && (values.features !== undefined || !values.tests)) {
  stop('eject has no --features and no --no-tests')
}

let plan: Plan
try {
  const root = resolve(path)
  plan =
    command === 'adopt'
      ? planAdopt({ root, features: features(values.features), tests: values.tests })
      : planEject({ root })
} catch (error) {
  if (error instanceof UsageError) stop(error.message)
  throw error
}
const dryRun = values['dry-run']
// A plan with an error writes no file: a part of a move to Veneer is not safe to keep.
if (dryRun) process.stdout.write(planDiff(plan))
else if (plan.ok) writePlan(plan)
report(plan, dryRun)
process.exit(plan.ok ? 0 : 1)
