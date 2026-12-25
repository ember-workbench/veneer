// `veneer functions <manifest> --out <file> [--check]`: the typed module of the server functions
// of a host. `fixtures/functions/server-functions.ts` is the expected module for the manifest of
// the fixtures of @veneer-ts/ssr. `pnpm typecheck` checks it with `strict` (tsconfig.tools.json),
// and the type test below uses it. The CLI tests run the build (`pnpm build` runs before the unit
// tests in `pnpm gate`).
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseManifest, type FunctionManifest } from '@veneer-ts/ssr'
import { functionsModule } from '../src/functions'
import type * as generated from './fixtures/functions/server-functions'

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const manifestPath = fileURLToPath(
  new URL('../../ssr/tests/fixtures/function-manifest.json', import.meta.url),
)
const manifest = parseManifest(JSON.parse(readFileSync(manifestPath, 'utf8')))
const expected = readFileSync(
  new URL('fixtures/functions/server-functions.ts', import.meta.url),
  'utf8',
)

describe('functionsModule', () => {
  it('writes the expected module for the manifest of the fixtures', () => {
    expect(functionsModule(manifest, '../../../../ssr/tests/fixtures/function-manifest.json')).toBe(
      expected,
    )
  })

  it('gives the same bytes for the functions in a different order', () => {
    const reversed: FunctionManifest = { version: 1, functions: [...manifest.functions].reverse() }
    expect(functionsModule(reversed, 'm.json')).toBe(functionsModule(manifest, 'm.json'))
  })

  it('writes arrays, nullable values and integer enums', () => {
    const module = functionsModule(
      parseManifest({
        version: 1,
        functions: [
          {
            name: 'pick',
            runtime: 'host',
            args: {
              type: 'object',
              properties: {
                ids: { type: ['array', 'null'], items: { type: ['integer', 'null'] } },
                level: { enum: [1, 2] },
                rows: {
                  type: 'array',
                  items: {
                    type: ['object', 'null'],
                    properties: { 'row-id': { type: 'string' } },
                    required: [],
                    additionalProperties: false,
                  },
                },
                modes: { type: 'array', items: { enum: ['a', 'b'] } },
              },
              required: ['level'],
              additionalProperties: false,
            },
            result: {
              type: ['object', 'null'],
              properties: {},
              required: [],
              additionalProperties: false,
            },
          },
        ],
      }),
      'm.json',
    )
    expect(module).toContain(
      'export interface PickArgs {\n' +
        '  ids?: (number | null)[] | null\n' +
        '  level: 1 | 2\n' +
        '  modes?: ("a" | "b")[]\n' +
        '  rows?: ({ rowId?: string } | null)[]\n' +
        '}\n' +
        'export type PickResult = Record<string, never> | null\n',
    )
    expect(module).toContain(
      '  { properties: { ids: {}, level: {}, modes: {}, rows: { items: { properties: { "row-id": {} } } } } },\n' +
        '  { properties: {} },\n',
    )
  })

  it('refuses a function name that gives a reserved word', () => {
    const none = { type: 'object', properties: {}, required: [], additionalProperties: false }
    const reserved = parseManifest({
      version: 1,
      functions: [{ name: 'delete', runtime: 'host', args: none, result: { type: 'null' } }],
    })
    expect(() => functionsModule(reserved, 'm.json')).toThrow(
      'the function "delete" gives the export delete, a reserved word: give the function a different name',
    )
  })
})

describe('the generated module', () => {
  it('has the types of the args and of the value, in camel case', () => {
    expectTypeOf<Parameters<typeof generated.createComment>[0]>().toEqualTypeOf<{
      body: string
      postId: number
    }>()
    expectTypeOf<Awaited<ReturnType<typeof generated.createComment>>>().toEqualTypeOf<{
      body: string
      id: number
    }>()
    expectTypeOf<generated.EchoArgs['note']>().toEqualTypeOf<string | null | undefined>()
    expectTypeOf<generated.EchoArgs['color']>().toEqualTypeOf<'red' | 'green' | 'blue'>()
    expectTypeOf<Awaited<ReturnType<typeof generated.nothing>>>().toEqualTypeOf<null>()
  })
})

describe('veneer functions', () => {
  let temp = ''
  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), 'veneer-functions-'))
    copyFileSync(manifestPath, join(temp, 'server-functions.json'))
  })
  afterEach(() => {
    rmSync(temp, { recursive: true, force: true })
  })

  const veneer = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], { cwd: temp, encoding: 'utf8' })
  const out = () => join(temp, 'app', 'server-functions.ts')
  const written = functionsModule(manifest, '../server-functions.json')

  it('writes the module, with the manifest path from the folder of the module', () => {
    const result = veneer('functions', 'server-functions.json', '--out', 'app/server-functions.ts')
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(
      'veneer functions: wrote 6 functions to app/server-functions.ts: badResult, createComment, echo, fail, leak, nothing\n',
    )
    expect(readFileSync(out(), 'utf8')).toBe(written)
  })

  it('--check: exits 0 when the module is current, and writes nothing', () => {
    veneer('functions', 'server-functions.json', '--out', 'app/server-functions.ts')
    const result = veneer(
      'functions',
      'server-functions.json',
      '--out',
      'app/server-functions.ts',
      '--check',
    )
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe('veneer functions: app/server-functions.ts is current\n')
    expect(result.status).toBe(0)
  })

  it('--check: exits 1 when the module is missing, and writes nothing', () => {
    const result = veneer('functions', 'server-functions.json', '--out', 'app/f.ts', '--check')
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(
      'veneer functions: app/f.ts is missing. Run: veneer functions server-functions.json --out app/f.ts\n',
    )
    expect(existsSync(join(temp, 'app', 'f.ts'))).toBe(false)
  })

  it('--check: exits 1 when the module is different, and does not change it', () => {
    veneer('functions', 'server-functions.json', '--out', 'app/server-functions.ts')
    writeFileSync(out(), `${written}// an edit\n`)
    const result = veneer(
      'functions',
      'server-functions.json',
      '--out',
      'app/server-functions.ts',
      '--check',
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(
      'veneer functions: app/server-functions.ts is not current. Run: veneer functions server-functions.json --out app/server-functions.ts\n',
    )
    expect(readFileSync(out(), 'utf8')).toBe(`${written}// an edit\n`)
  })

  it('refuses a manifest that is not valid, and writes nothing', () => {
    writeFileSync(join(temp, 'bad.json'), '{"version": 2, "functions": []}')
    const result = veneer('functions', 'bad.json', '--out', 'f.ts')
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('veneer functions: bad.json: version must be 1\n')
    expect(existsSync(join(temp, 'f.ts'))).toBe(false)
  })

  it('stops for an option of adopt, and writes nothing', () => {
    const args = ['functions', 'server-functions.json', '--out', 'app/server-functions.ts']
    const dryRun = veneer(...args, '--dry-run')
    expect(dryRun.status).toBe(2)
    expect(dryRun.stderr).toMatch(/^veneer: only adopt and eject have --dry-run\n/)
    for (const option of [['--features', 'vite'], ['--no-tests']]) {
      const result = veneer(...args, ...option)
      expect(result.status).toBe(2)
      expect(result.stderr).toMatch(/^veneer: only adopt has --features and --no-tests\n/)
    }
    expect(existsSync(out())).toBe(false)
  })

  it('needs one manifest and --out', () => {
    expect(veneer('functions', '--out', 'f.ts').stderr).toContain(
      'veneer: functions needs one manifest',
    )
    expect(veneer('functions', 'server-functions.json').stderr).toContain(
      'veneer: functions needs --out <file>',
    )
    expect(veneer('adopt', '--check').stderr).toContain('veneer: only functions has --check')
  })
})
