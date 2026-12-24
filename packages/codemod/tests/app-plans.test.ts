// A test of the current output of planAdopt and planEject. The fixture app-plans.json holds the
// plan of each app below, for each set of features. A change to the code must not change it.
// Run with UPDATE_PLANS=1 to write the fixture again.
import { afterAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  FEATURES,
  planAdopt,
  planEject,
  UsageError,
  writePlan,
  type Feature,
  type Plan,
} from '../src/app'

const fixture = fileURLToPath(new URL('fixtures/app-plans.json', import.meta.url))
const temp = mkdtempSync(join(tmpdir(), 'veneer-plans-'))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

// adopt writes the Veneer packages at the version of this package. The fixture has 0.0.0.
const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string }
const withFixtureVersion = (json: string) => json.split(`^${version}`).join('^0.0.0')

type Files = Record<string, string>

const pkg = (fields: Record<string, unknown>): string =>
  `${JSON.stringify({ name: 'a', ...fields }, null, 2)}\n`
const EMBER = (range: string) => pkg({ devDependencies: { 'ember-source': range } })
const VITE = 'export default { plugins: [] }\n'
const VITE_DONE =
  "import { veneerLiterals } from '@veneer-ts/compiler/vite'\nexport default { plugins: [veneerLiterals()] }\n"
const GJS = [
  "import Component from '@glimmer/component';",
  "import { array, hash } from '@ember/helper';",
  'export default class A extends Component {',
  '  <template>{{foo (array 1 2) (hash a=1)}} {{concat "a" @b}}</template>',
  '}',
  '',
].join('\n')
const GJS_CONCAT = [
  "import { array, concat } from '@ember/helper';",
  'export default <template>{{foo (array 1) (concat "a" @b)}}</template>',
  '',
].join('\n')
const HBS = '{{foo (array 1 2)}} {{bar (hash a=1)}}\n'
const GTS_PRIVATE = [
  "import Component from '@glimmer/component';",
  'export default class P extends Component {',
  '  #v = 1;',
  '  <template>{{this.#v}} {{foo (array 1)}}</template>',
  '}',
  '',
].join('\n')
const GTS_ETC = [
  'export default class H {',
  '  <template>{{foo (a=1) (array 1)}}</template>',
  '}',
  '',
].join('\n')
const BAD_HBS = '{{foo (array 1}}\n'
const SCRIPT_OTHER = pkg({
  devDependencies: { 'ember-source': '^7.4.2' },
  scripts: { 'test:veneer': 'echo other' },
})

interface App {
  files: Files
  installed?: string
}

const APPS: Record<string, App> = {
  empty: { files: { 'package.json': pkg({}) } },
  'empty-dev': { files: { 'package.json': pkg({ devDependencies: {} }) } },
  plain: { files: { 'package.json': EMBER('^7.4.2'), 'vite.config.mjs': VITE } },
  'plain-templates': {
    files: {
      'package.json': EMBER('^7.4.2'),
      'vite.config.mjs': VITE,
      'app/a.gjs': GJS,
      'app/t.hbs': HBS,
    },
  },
  'old-ember': {
    files: {
      'package.json': EMBER('~6.8.0'),
      'vite.config.js': VITE,
      'app/a.gjs': GJS,
      'app/t.hbs': HBS,
    },
  },
  'old-patch': {
    files: { 'package.json': EMBER('7.4.1'), 'vite.config.ts': VITE, 'app/a.gjs': GJS },
  },
  'dep-field': {
    files: {
      'package.json': pkg({
        dependencies: { 'ember-source': '>= 7.0.0' },
        scripts: { build: 'x' },
      }),
      'vite.config.mjs': VITE,
      'app/a.gjs': GJS,
    },
  },
  'bad-range': {
    files: { 'package.json': EMBER('latest'), 'vite.config.mjs': VITE, 'app/a.gjs': GJS },
  },
  'bad-range-installed': {
    files: { 'package.json': EMBER('latest'), 'vite.config.mjs': VITE, 'app/a.gjs': GJS },
    installed: '7.5.0',
  },
  'installed-old': {
    files: { 'package.json': EMBER('^7.4.2'), 'vite.config.mjs': VITE, 'app/a.gjs': GJS },
    installed: '7.0.1',
  },
  'installed-new': {
    files: { 'package.json': EMBER('^7.4.2'), 'vite.config.mjs': VITE, 'app/a.gjs': GJS },
    installed: '7.4.3',
  },
  'installed-junk': {
    files: { 'package.json': EMBER('^7.4.2'), 'vite.config.mjs': VITE, 'app/a.gjs': GJS },
    installed: 'junk',
  },
  'alias-already': {
    files: {
      'package.json': EMBER('npm:@veneer-ts/ember-source@7.4.2-veneer.1'),
      'vite.config.mjs': VITE_DONE,
      'app/a.gjs': GJS,
    },
  },
  'alias-prerelease': {
    files: {
      'package.json': EMBER('7.5.0-beta.1'),
      'vite.config.mjs': VITE,
      'app/a.gts': GJS,
    },
  },
  'no-ember': {
    files: {
      'package.json': pkg({ devDependencies: {} }),
      'vite.config.mjs': VITE,
      'app/a.gjs': GJS,
      'app/t.hbs': HBS,
    },
  },
  'no-vite': { files: { 'package.json': EMBER('^7.4.2'), 'app/a.gjs': GJS } },
  'vite-done': {
    files: { 'package.json': EMBER('^7.4.2'), 'vite.config.mjs': VITE_DONE, 'app/a.gjs': GJS },
  },
  'vite-odd': {
    files: { 'package.json': EMBER('^7.4.2'), 'vite.config.mjs': 'export default {}\n' },
  },
  'script-other': {
    files: { 'package.json': SCRIPT_OTHER, 'vite.config.mjs': VITE, 'app/a.gjs': GJS },
  },
  'bad-template': {
    files: {
      'package.json': EMBER('^7.4.2'),
      'vite.config.mjs': VITE,
      'app/a.gjs': GJS,
      'app/bad.hbs': BAD_HBS,
      'app/node_modules/x.hbs': HBS,
      'app/dist/x.hbs': HBS,
      'app/.hidden/x.hbs': HBS,
    },
  },
  'has-literals': {
    files: {
      'package.json': EMBER('^7.4.2'),
      'vite.config.mjs': VITE,
      'app/p.gts': GTS_PRIVATE,
      'app/h.gts': GTS_ETC,
      'app/a.gjs': GJS,
    },
  },
  'foreign-test': {
    files: {
      'package.json': EMBER('^7.4.2'),
      'vite.config.mjs': VITE,
      'app/a.gjs': GJS,
      'tests/veneer/app/a.gjs.test.mjs': 'not written by adopt\n',
      'tests/veneer/vite.config.mjs.test.mjs': 'not written by adopt\n',
      'tests/veneer/package.json.test.mjs': 'not written by adopt\n',
    },
  },
}

function build(name: string, app: App): string {
  const root = join(temp, name)
  for (const [path, text] of Object.entries(app.files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  if (app.installed !== undefined) {
    const path = join(root, 'node_modules/ember-source/package.json')
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ version: app.installed }))
  }
  return root
}

const clean = (plan: Plan, root: string) =>
  JSON.parse(
    JSON.stringify({ ...plan, root: '<root>' })
      .split(root)
      .join('<root>'),
  ) as unknown

function tree(root: string): Files {
  const files: Files = {}
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.name === 'node_modules') continue
      if (entry.isDirectory()) walk(path)
      else files[relative(root, path)] = readFileSync(path, 'utf8')
    }
  }
  walk(root)
  return files
}

function subsets(): Feature[][] {
  const out: Feature[][] = []
  for (let mask = 0; mask < 1 << FEATURES.length; mask++) {
    out.push(FEATURES.filter((_, index) => mask & (1 << index)))
  }
  return out
}

function adoptPlans(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [name, app] of Object.entries(APPS)) {
    const root = build(`adopt-${name}`, app)
    out[`${name}/default`] = clean(planAdopt({ root }), root)
    for (const features of subsets()) {
      for (const tests of [true, false]) {
        const plan = planAdopt({ root, features, tests })
        out[`${name}/${features.join('+')}/${tests}`] = clean(plan, root)
      }
    }
  }
  return out
}

/** Apps that veneer adopt changed (all features), then a change, then eject. */
const EJECTS: Record<string, { app: string; edit?: (root: string) => void }> = {
  adopted: { app: 'plain-templates' },
  'adopted-old': { app: 'old-ember' },
  'adopted-installed-old': { app: 'installed-old' },
  'adopted-dep-field': { app: 'dep-field' },
  'adopted-prerelease': { app: 'alias-prerelease' },
  'adopted-bad-template': { app: 'bad-template' },
  'adopted-script-other': { app: 'script-other' },
  'adopted-then-edited': {
    app: 'plain-templates',
    edit: root =>
      writeFileSync(
        join(root, 'app/a.gjs'),
        `${readFileSync(join(root, 'app/a.gjs'), 'utf8')}// edited\n`,
      ),
  },
  'adopted-no-tests': {
    app: 'plain-templates',
    edit: root => rmSync(join(root, 'tests'), { recursive: true }),
  },
  'adopted-no-package-test': {
    app: 'plain-templates',
    edit: root => rmSync(join(root, 'tests/veneer/package.json.test.mjs')),
  },
  'adopted-empty-scripts': {
    app: 'empty-dev',
    edit: root =>
      writeFileSync(join(root, 'package.json'), pkg({ devDependencies: {}, scripts: {} })),
  },
  'adopted-vite-odd': {
    app: 'plain-templates',
    edit: root => writeFileSync(join(root, 'vite.config.mjs'), 'export default {}\n'),
  },
}

function ejectPlans(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [name, app] of Object.entries(APPS)) {
    const root = build(`eject-${name}`, app)
    out[`plain/${name}`] = clean(planEject({ root }), root)
  }
  for (const [name, { app, edit }] of Object.entries(EJECTS)) {
    const root = build(`eject-after-${name}`, APPS[app]!)
    writePlan(planAdopt({ root, features: [...FEATURES] }))
    edit?.(root)
    const plan = planEject({ root })
    out[`after/${name}`] = clean(plan, root)
    writePlan(plan)
    out[`after/${name}/tree`] = tree(root)
  }
  for (const [name, files] of Object.entries(PRIVATE)) {
    const root = build(`eject-private-${name}`, { files })
    out[`private/${name}`] = clean(planEject({ root }), root)
  }
  return out
}

const PRIVATE: Record<string, Files> = {
  gts: { 'package.json': EMBER('^7.4.2'), 'app/p.gts': GTS_PRIVATE, 'vite.config.mjs': VITE_DONE },
  'gjs-old': { 'package.json': EMBER('~6.8.0'), 'app/p.gjs': GTS_PRIVATE },
  'hash-only': {
    'package.json': EMBER('^7.4.2'),
    'app/h.hbs': '{{foo (a=1)}}\n',
    'vite.config.mjs': VITE_DONE.replace('veneerLiterals()', 'veneerLiterals( '),
  },
}

/** The fixture keeps one short hash for each plan, so that it stays small. */
function digest(plans: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(plans).map(([key, plan]) => [
      key,
      createHash('sha256')
        .update(withFixtureVersion(JSON.stringify(plan)))
        .digest('hex')
        .slice(0, 16),
    ]),
  )
}

function current(): Record<string, Record<string, string>> {
  return { adopt: digest(adoptPlans()), eject: digest(ejectPlans()) }
}

describe('planAdopt and planEject', () => {
  it('give the plans of the fixture', () => {
    const plans = current()
    if (process.env.UPDATE_PLANS) writeFileSync(fixture, `${JSON.stringify(plans, null, 1)}\n`)
    expect(plans).toEqual(JSON.parse(readFileSync(fixture, 'utf8')))
  })

  it('remove the empty test folders for a root with a "/" at its end', () => {
    const root = `${build('slash', { files: { 'package.json': EMBER('^7.4.2'), 'vite.config.mjs': VITE, 'app/a.hbs': HBS } })}/`
    writePlan(planAdopt({ root }))
    expect(readdirSync(root)).toContain('tests')
    writePlan(planEject({ root }))
    expect(readdirSync(root)).not.toContain('tests')
  })

  it('keep a folder that has a file of the app', () => {
    const files = { 'package.json': EMBER('^7.4.2'), 'vite.config.mjs': VITE, 'tests/a.js': '//\n' }
    const root = build('own-test', { files })
    writePlan(planAdopt({ root }))
    writePlan(planEject({ root }))
    expect(readdirSync(join(root, 'tests'))).toEqual(['a.js'])
  })

  it('tell that the imports of array and hash stay only for a module with a literal', () => {
    const old = { 'package.json': EMBER('~6.8.0'), 'vite.config.mjs': VITE }
    const kept = (root: string, features: Feature[]) =>
      planAdopt({ root, features }).messages.filter(({ text }) =>
        text.includes("'@ember/helper' stay"),
      )
    const module = build('kept-module', { files: { ...old, 'app/a.gjs': GJS_CONCAT } })
    expect(kept(module, ['vite', 'literals'])).toHaveLength(1)
    expect(kept(module, ['vite', 'strings'])).toHaveLength(0)
    const template = build('kept-template', { files: { ...old, 'app/t.hbs': HBS } })
    expect(kept(template, ['vite', 'literals'])).toHaveLength(0)
  })

  it('add the test:veneer script when only a template changes', () => {
    const devDependencies = { '@veneer-ts/compiler': '^0.0.0', '@veneer-ts/ember': '^0.0.0' }
    const root = build('only-script', {
      files: {
        'package.json': pkg({ devDependencies }),
        'vite.config.mjs': VITE_DONE,
        'app/t.hbs': HBS,
      },
    })
    const change = planAdopt({ root }).changes.find(({ path }) => path === 'package.json')
    expect(JSON.parse(change?.after ?? '{}').scripts).toHaveProperty('test:veneer')
  })

  it('stop with a UsageError for a folder with no package.json or a bad one', () => {
    const none = join(temp, 'none')
    mkdirSync(none)
    expect(() => planAdopt({ root: none })).toThrow(UsageError)
    expect(() => planEject({ root: none })).toThrow(
      `${none} has no package.json. Give the folder of the app.`,
    )
    const bad = build('bad-json', { files: { 'package.json': '{' } })
    expect(() => planAdopt({ root: bad })).toThrow(/^package.json is not JSON: /)
    expect(() => planEject({ root: bad })).toThrow(UsageError)
  })
})
