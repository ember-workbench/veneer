// A test of the text that `veneer adopt` and `veneer eject` print, and of their exit codes. The
// fixture cli-report.json keeps the full output of each run. Run with UPDATE_REPORT=1 to write
// the fixture again. The test runs the build (`pnpm build` runs before the unit tests).
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const fixture = fileURLToPath(new URL('fixtures/cli-report.json', import.meta.url))
const temp = mkdtempSync(join(tmpdir(), 'veneer-report-'))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

// adopt writes the Veneer packages at the version of this package. The fixture has 0.0.0.
const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string }
const withFixtureVersion = (json: string) => json.split(`^${version}`).join('^0.0.0')

const PKG = '{\n  "name": "a",\n  "devDependencies": {\n    "ember-source": "^7.4.2"\n  }\n}\n'
const VITE = 'export default { plugins: [] }\n'
const GJS =
  "import { array } from '@ember/helper';\nexport default class A {\n  <template>{{foo (array 1 2)}}</template>\n}\n"

type Files = Record<string, string>

function build(name: string, files: Files): string {
  const root = join(temp, name)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

function tree(root: string): Files {
  const files: Files = {}
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else files[relative(root, path)] = readFileSync(path, 'utf8')
    }
  }
  walk(root)
  return files
}

function veneer(root: string, ...args: string[]) {
  if (!existsSync(cli)) throw new Error(`${cli} is missing: run pnpm build first`)
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' })
  const clean = (text: string) => text.split(root).join('<root>')
  return { status: result.status, stdout: clean(result.stdout), stderr: clean(result.stderr) }
}

const APP: Files = { 'package.json': PKG, 'vite.config.mjs': VITE, 'app/a.gjs': GJS }
const ALL = 'literals,strings,vite,service,ember-source'

function runs(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const record = (name: string, root: string, ...args: string[]) => {
    out[name] = { ...veneer(root, ...args), tree: tree(root) }
  }
  const adopt = (name: string, files: Files, ...args: string[]) =>
    record(name, build(name, files), 'adopt', '.', ...args)
  adopt('adopt', APP)
  adopt('adopt-all', APP, '--features', ALL)
  adopt('adopt-dry', APP, '--dry-run')
  adopt('adopt-no-tests', APP, '--no-tests')
  adopt('adopt-no-tests-dry', APP, '--no-tests', '--dry-run')
  adopt('adopt-one-file', { 'package.json': PKG }, '--features', 'service')
  adopt('adopt-one-file-dry', { 'package.json': PKG }, '--features', 'service', '--dry-run')
  adopt('adopt-nothing', { 'package.json': PKG }, '--features', 'literals')
  adopt('adopt-no-vite', { 'package.json': PKG, 'app/a.gjs': GJS }, '--features', 'literals')
  adopt('adopt-error-dry', { 'package.json': PKG, 'app/a.gjs': GJS }, '--dry-run')
  adopt('adopt-old-ember', { ...APP, 'package.json': PKG.replace('^7.4.2', '~6.8.0') })
  adopt('adopt-features', APP, '--features', ' vite , service ')
  adopt('adopt-no-features', APP, '--features', ',')
  adopt('adopt-bad-feature', APP, '--features', 'vite,x,y')
  adopt('adopt-two-paths', APP, 'extra')
  for (const [name, args] of [
    ['eject', []],
    ['eject-dry', ['--dry-run']],
  ] as const) {
    const root = build(name, APP)
    veneer(root, 'adopt', '.', '--features', ALL)
    record(name, root, 'eject', '.', ...args)
  }
  const one = build('eject-one', { 'package.json': PKG })
  veneer(one, 'adopt', '.', '--features', 'service')
  record('eject-one', one, 'eject', '.')
  record('eject-nothing', build('eject-nothing', { 'package.json': PKG }), 'eject', '.')
  record(
    'eject-error',
    build('eject-error', { ...APP, 'vite.config.mjs': 'export default {}\n' }),
    'eject',
    '.',
  )
  record('eject-features', build('eject-features', APP), 'eject', '.', '--features', 'vite')
  record('eject-no-tests', build('eject-no-tests', APP), 'eject', '.', '--no-tests')
  record('no-package', build('no-package', { 'a.txt': 'x' }), 'adopt', '.')
  record('unknown', build('unknown', APP), 'frob')
  record('none', build('none', APP))
  record('check', build('check', APP), 'adopt', '--check')
  record('runtime', build('runtime', APP), 'adopt', '--runtime', 'js')
  record('out', build('out', APP), 'adopt', '--out', 'x')
  record('help', build('help', APP), '--help')
  return out
}

describe('the text of veneer adopt and veneer eject', () => {
  it('is the text of the fixture', { timeout: 120000 }, () => {
    const current = runs()
    if (process.env.UPDATE_REPORT) writeFileSync(fixture, `${JSON.stringify(current, null, 1)}\n`)
    expect(JSON.parse(withFixtureVersion(JSON.stringify(current)))).toEqual(
      JSON.parse(readFileSync(fixture, 'utf8')),
    )
  })
})
