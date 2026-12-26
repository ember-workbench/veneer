import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unifiedDiff } from '../src/diff'

// The CLI test runs the build (`pnpm build` runs before the unit tests in `pnpm gate`).
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const fixtures = fileURLToPath(new URL('fixtures', import.meta.url))
// The tests that veneer adopt writes import @veneer-ts/compiler. In the temporary app, a link in
// node_modules points to the compiler package of this repository (its build is in dist).
const compiler = fileURLToPath(new URL('../../compiler', import.meta.url))

let temp = ''
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'veneer-codemod-'))
})
afterEach(() => {
  rmSync(temp, { recursive: true, force: true })
})

/** Each file under the folder (not node_modules), by path, with its text. */
function tree(folder: string): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.name === 'node_modules') continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else files[relative(folder, path)] = readFileSync(path, 'utf8')
    }
  }
  walk(folder)
  return files
}

// veneer adopt writes the Veneer packages at the version of this package. The fixtures write
// "^0.0.0", so a version bump does not change them.
const veneerVersion = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string
  }
).version

/** The expected files of a fixture, with the Veneer packages at the version of this package. */
function expectedTree(name: string): Record<string, string> {
  const files = tree(join(fixtures, name, 'expected'))
  files['package.json'] = files['package.json']!.replace(
    /("@veneer-ts\/[^"]+": "\^)0\.0\.0"/g,
    `$1${veneerVersion}"`,
  )
  return files
}

/** Each folder under the folder (not node_modules). */
function folders(folder: string): string[] {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules') continue
      found.push(relative(folder, join(dir, entry.name)))
      walk(join(dir, entry.name))
    }
  }
  walk(folder)
  return found.sort()
}

/** Copies the input app of a fixture to a temporary folder. */
function app(name: string): string {
  const root = join(temp, name)
  cpSync(join(fixtures, name, 'input'), root, { recursive: true })
  return root
}

function run(...args: string[]) {
  if (!existsSync(cli)) throw new Error(`${cli} is missing: run pnpm build first`)
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: temp, encoding: 'utf8' })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

/** Runs the tests that veneer adopt wrote, as `npm run test:veneer` does. */
function runWrittenTests(root: string) {
  mkdirSync(join(root, 'node_modules/@veneer-ts'), { recursive: true })
  symlinkSync(compiler, join(root, 'node_modules/@veneer-ts/compiler'), 'dir')
  const result = spawnSync(process.execPath, ['--test', 'tests/veneer/**/*.test.mjs'], {
    cwd: root,
    encoding: 'utf8',
  })
  return { status: result.status, output: result.stdout + result.stderr }
}

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

const ALL = 'literals,strings,vite,service,ember-source'

// The classic app runs the default features. The modern app runs all the features.
const cases = [
  {
    name: 'classic',
    features: [] as string[],
    corrupt: ['app/templates/index.hbs', '"green", "blue"]', '"green", "pink"]'],
  },
  {
    name: 'modern',
    features: ['--features', ALL],
    corrupt: ['app/components/profile-card.gjs', '[1, 2]', '[1, 3]'],
  },
] as const

describe('veneer', () => {
  it('starts with a hashbang, so npm can link it as a bin', () => {
    if (!existsSync(cli)) throw new Error(`${cli} is missing: run pnpm build first`)
    expect(readFileSync(cli, 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true)
  })

  it('--help shows the usage and says that Veneer is not released', () => {
    const result = run('--help')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('usage: veneer adopt [path]')
    expect(result.stdout).toContain('veneer add [items...]')
    expect(result.stdout).toContain('veneer list')
    expect(result.stdout).toContain('Veneer is not released.')
  })
})

// `add`, `list` and `--version` go to the copy engine (lib/copy.mjs). It reads registry/, which
// the build of the package writes.
describe('veneer add and veneer list', () => {
  const pkg = fileURLToPath(new URL('..', import.meta.url))

  it('list shows the items of the registry', () => {
    const result = run('list')
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('head\nislands\nquery-params\nwith-args\n')
  })

  it('--version and -v show the version of the package', () => {
    const { version } = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')) as {
      version: string
    }
    expect(run('--version').stdout).toBe(`${version}\n`)
    expect(run('-v').stdout).toBe(`${version}\n`)
  })

  it('add copies the source of an item into app/veneer, and records it in veneer.json', () => {
    const root = join(temp, 'my-app')
    write(root, 'package.json', JSON.stringify({ name: 'my-app' }))
    const result = run('add', 'with-args', '--cwd', root)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('Created app/veneer/shims/with-args.ts')
    for (const file of ['with-args.ts', 'version.ts']) {
      expect(readFileSync(join(root, 'app/veneer/shims', file), 'utf8')).toBe(
        readFileSync(join(pkg, '../shims/src', file), 'utf8'),
      )
    }
    const record = JSON.parse(readFileSync(join(root, 'veneer.json'), 'utf8')) as {
      path: string
    }
    expect(record.path).toBe('app/veneer')
    expect(run('add', 'with-args', '--cwd', root).stdout).toContain('Everything is up to date.')
  })

  it('add --help shows the options of add, and an unknown item stops with exit 1', () => {
    const help = run('add', '--help')
    expect(help.status).toBe(0)
    expect(help.stdout).toContain('Usage: veneer add [items...] [options]')
    const unknown = run('add', 'heda', '--cwd', temp)
    expect(unknown.status).toBe(1)
    expect(unknown.stderr).toContain('Unknown item "heda". Did you mean: head?')
  })
})

describe.each(cases)('veneer adopt: the $name app', ({ name, features, corrupt }) => {
  it('gives the expected files', () => {
    const root = app(name)
    const result = run('adopt', root, ...features)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Veneer is not released.')
    expect(tree(root)).toEqual(expectedTree(name))
  })

  it('writes tests that pass with node --test', () => {
    const root = app(name)
    expect(run('adopt', root, ...features).status).toBe(0)
    const result = runWrittenTests(root)
    expect(result.output).toMatch(/^(?:#|ℹ) fail 0$/m)
    expect(result.status).toBe(0)
  })

  it('writes a test that fails when a changed template has a different Veneer build', () => {
    const root = app(name)
    expect(run('adopt', root, ...features).status).toBe(0)
    const [file, from, to] = corrupt
    const text = readFileSync(join(root, file), 'utf8')
    expect(text).toContain(from)
    writeFileSync(join(root, file), text.replace(from, to))
    const result = runWrittenTests(root)
    expect(result.status).toBe(1)
    expect(result.output).toContain(
      `${file}: the Veneer build is the template from before veneer adopt`,
    )
    expect(result.output).toMatch(/^(?:#|ℹ) fail 1$/m)
  })

  it('changes nothing when it runs a second time', () => {
    const root = app(name)
    expect(run('adopt', root, ...features).status).toBe(0)
    const result = run('adopt', root, ...features)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('veneer adopt: changed 0 files, and wrote 0 tests.')
    expect(tree(root)).toEqual(expectedTree(name))
  })

  it('with --dry-run, shows the diff of each change and writes no file', () => {
    const root = app(name)
    const before = tree(root)
    const result = run('adopt', root, ...features, '--dry-run')
    expect(result.status).toBe(0)
    expect(tree(root)).toEqual(before)
    const after = expectedTree(name)
    const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    const diffs = paths
      .filter(path => before[path] !== after[path])
      .map(path => unifiedDiff(path, before[path] ?? null, after[path] ?? null))
    const shown = result.stdout.slice(0, result.stdout.indexOf('veneer adopt: would change'))
    for (const diff of diffs) expect(shown).toContain(diff)
    expect(shown.length).toBe(diffs.reduce((length, diff) => length + diff.length, 0))
  })

  it('then veneer eject gives back each file byte for byte', () => {
    const root = app(name)
    const files = tree(root)
    const dirs = folders(root)
    expect(run('adopt', root, ...features).status).toBe(0)
    const result = run('eject', root)
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(tree(root)).toEqual(files)
    expect(folders(root)).toEqual(dirs)
  })
})

describe('veneer adopt', () => {
  it('with --no-tests, writes no test and no test:veneer script', () => {
    const root = app('modern')
    expect(run('adopt', root, '--features', ALL, '--no-tests').status).toBe(0)
    const files = expectedTree('modern')
    const want = Object.fromEntries(
      Object.entries(files).filter(([path]) => !path.startsWith('tests/veneer/')),
    )
    want['package.json'] = want['package.json']!.replace(
      ',\n    "test:veneer": "node --test \\"tests/veneer/**/*.test.mjs\\""',
      '',
    )
    expect(tree(root)).toEqual(want)
  })

  it('stops with exit 1 and changes no file when a feature cannot change the app', () => {
    // An app without a Vite config: the Veneer compiler runs only as a Vite plugin.
    const root = join(temp, 'no-vite')
    write(
      root,
      'package.json',
      '{\n  "name": "a",\n  "devDependencies": {\n    "ember-source": "~5.12.0"\n  }\n}\n',
    )
    write(root, 'app/templates/a.hbs', '{{foo (array 1)}}\n')
    const before = tree(root)
    const result = run('adopt', root)
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('veneer adopt: changed no file, because of the errors below.')
    expect(result.stderr).toContain('error: vite: the app has no vite.config.js')
    expect(result.stderr).toContain('--features')
    expect(tree(root)).toEqual(before)
  })

  it('with only the features that can change the app, changes the app', () => {
    const root = join(temp, 'no-vite')
    write(
      root,
      'package.json',
      '{\n  "name": "a",\n  "devDependencies": {\n    "ember-source": "~5.12.0"\n  }\n}\n',
    )
    write(root, 'app/templates/a.hbs', '{{foo (array 1)}}\n')
    const result = run('adopt', root, '--features', 'service')
    expect(result.status).toBe(0)
    expect(tree(root)['package.json']).toContain(`"@veneer-ts/ember": "^${veneerVersion}"`)
    expect(tree(root)['app/templates/a.hbs']).toBe('{{foo (array 1)}}\n')
  })

  it('stops with exit 2 for an unknown feature, an unknown command or a folder with no package.json', () => {
    const feature = run('adopt', temp, '--features', 'literals,nope')
    expect(feature.status).toBe(2)
    expect(feature.stderr).toContain('unknown feature "nope"')
    const command = run('frob')
    expect(command.status).toBe(2)
    expect(command.stderr).toContain('unknown command "frob"')
    const folder = run('adopt', temp)
    expect(folder.status).toBe(2)
    expect(folder.stderr).toContain('has no package.json')
  })
})

describe('veneer eject', () => {
  it('stops with exit 2 for --features and --no-tests', () => {
    expect(run('eject', temp, '--features', 'literals').status).toBe(2)
    expect(run('eject', temp, '--no-tests').status).toBe(2)
  })

  it('says that ember-source has its range from before veneer adopt again', () => {
    const root = app('modern')
    expect(run('adopt', root, '--features', ALL).status).toBe(0)
    const result = run('eject', root)
    expect(result.stdout).toContain(
      'ember-source: "npm:@veneer-ts/ember-source@7.4.2-veneer.1" became "^7.4.2" again.',
    )
  })
})

// Veneer syntax that veneer adopt does not write: a hash literal, `(key=value)`, and a private
// name in the template of a class, `this.#name`. veneer eject writes the Veneer build.
describe('veneer eject: hash literals and private names', () => {
  const card = [
    "import Component from '@glimmer/component';",
    'export default class Card extends Component {',
    "  #title = 'Card';",
    '  <template>',
    '    <Child @options={{(size="large" tags=["a"])}} />',
    '    {{#let (title=this.#title) as |o|}}{{o.title}} {{this.#title.length}}{{/let}}',
    '  </template>',
    '}',
    '',
  ].join('\n')
  const ejected = (header: string) =>
    [
      `${header}import Component from '@glimmer/component';`,
      'export default class Card extends Component {',
      "  #title = 'Card';",
      '  static { __veneer_private_title = (o) => o.#title; } <template>',
      '    <Child @options={{(hash size="large" tags=(array "a"))}} />',
      '    {{#let (hash title=(__veneer_private_title this)) as |o|}}{{o.title}} {{(get (__veneer_private_title this) "length")}}{{/let}}',
      '  </template>',
      '}',
      '',
    ].join('\n')

  function eject(range: string, file: string) {
    const root = join(temp, 'app')
    write(
      root,
      'package.json',
      `{\n  "name": "a",\n  "devDependencies": {\n    "ember-source": "${range}"\n  }\n}\n`,
    )
    write(root, file, card)
    const result = run('eject', root)
    return { ...result, text: tree(root)[file] }
  }

  it('writes (hash) and an accessor for each private name, with no import of array and hash', () => {
    const file = 'app/components/card.gjs'
    const result = eject('^7.4.2', file)
    expect(result.status).toBe(0)
    expect(result.text).toBe(
      ejected("import { get } from '@ember/helper';let __veneer_private_title;"),
    )
    expect(result.stdout).toContain(
      `${file}: wrote a helper call ((array), (hash) or (concat)) in place of each literal.`,
    )
    expect(result.stdout).toContain(
      `${file}: wrote an accessor function for each private name in a template (this.#name), and set it in a static block of the class.`,
    )
    expect(result.stderr).toBe('')
  })

  it('imports array and hash for an ember-source before 7.1: they are not keywords there', () => {
    const result = eject('~6.8.0', 'app/components/card.gjs')
    expect(result.status).toBe(0)
    expect(result.text).toBe(
      ejected("import { array, get, hash } from '@ember/helper';let __veneer_private_title;"),
    )
  })

  it('gives the accessor the type any in a .gts module, with a warning', () => {
    const file = 'app/components/card.gts'
    const result = eject('^7.4.2', file)
    expect(result.status).toBe(0)
    expect(result.text).toBe(
      ejected("import { get } from '@ember/helper';let __veneer_private_title: (o: any) => any;"),
    )
    expect(result.stderr).toContain(
      `warning: ${file}: the accessor of a private name has the type any. Glint does not check the value that the template reads.`,
    )
  })

  it('veneer adopt does not change the file', () => {
    const root = join(temp, 'app')
    write(root, 'package.json', '{\n  "name": "a",\n  "devDependencies": {}\n}\n')
    write(root, 'vite.config.mjs', 'export default { plugins: [] }\n')
    const secret = [
      "import Component from '@glimmer/component';",
      'export default class Secret extends Component {',
      '  #value = 1;',
      '  <template>{{this.#value}} {{concat "a" "b"}}</template>',
      '}',
      '',
    ].join('\n')
    write(root, 'app/components/card.gjs', card)
    write(root, 'app/components/secret.gjs', secret)
    write(root, 'app/templates/a.hbs', '{{foo (a=1)}} {{bar (array 1)}}\n')
    const result = run('adopt', root, '--features', 'vite,literals,strings', '--no-tests')
    expect(result.status).toBe(0)
    expect(tree(root)['app/components/card.gjs']).toBe(card)
    expect(tree(root)['app/components/secret.gjs']).toBe(secret)
    expect(tree(root)['app/templates/a.hbs']).toBe('{{foo (a=1)}} {{bar (array 1)}}\n')
    expect(result.stdout).toContain(
      'app/components/card.gjs: not changed. It has a Veneer hash literal at line 5, column 23 already.',
    )
    expect(result.stdout).toContain(
      'app/components/secret.gjs: not changed. It has a Veneer private name (this.#name) at line 4, column 15 already.',
    )
    expect(result.stdout).toContain(
      'app/templates/a.hbs: not changed. It has a Veneer hash literal at line 1, column 7 already.',
    )
  })
})
