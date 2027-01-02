import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { STEPS, stepsFrom } from './gate.mjs'

const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).scripts

test('the gate runs each check of CI, format first and the site last', () => {
  assert.deepEqual(
    STEPS.map(([name]) => name),
    [
      'format',
      'build',
      'lint',
      'lint-ruby',
      'lint-go',
      'typecheck',
      'unit',
      'browser',
      'demos',
      'edge',
      'ruby',
      'python',
      'laravel',
      'go',
      'hosts-e2e',
      'docs',
      'site',
    ],
  )
})

test('the site step builds and checks what pages.yml builds and checks', () => {
  const pages = readFileSync(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8')
  assert.match(pages, /build: pnpm build:pages/)
  for (const command of ['pnpm site:build', 'pnpm site:check']) {
    assert.ok(scripts['build:pages'].split(' && ').includes(command), `build:pages runs ${command}`)
    assert.ok(scripts['site:gate']?.includes(command), `site:gate runs ${command}`)
  }
})

test('each step is a script of the root package.json', () => {
  for (const [, command] of STEPS) assert.ok(scripts[command.replace('pnpm ', '')], command)
})

test('CI runs the gate and no other check', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const runs = [...ci.matchAll(/^\s+(?:- )?run: (.+)$/gm)].map(match => match[1])
  assert.equal(runs.filter(run => run.startsWith('pnpm ')).at(-1), 'pnpm gate')
  assert.deepEqual(
    // Setup only: install the packages, and Chromium for the browser step.
    runs.filter(run => /^pnpm (?!install |gate$|exec playwright install )/.test(run)),
    [],
    'CI runs a pnpm check that the gate does not run',
  )
})

test('stepsFrom starts at a step, and refuses a step that does not exist', () => {
  assert.deepEqual(
    stepsFrom('docs').map(([name]) => name),
    ['docs', 'site'],
  )
  assert.throws(() => stepsFrom('nope'), /no step nope/)
})

test('the demos step builds the demos as Vercel does, then drives each demo in Chromium', () => {
  const step = STEPS.find(([name]) => name === 'demos')
  assert.equal(step?.[1], 'pnpm test:demos')
  assert.match(scripts['test:demos'], /pnpm --filter veneer-demos build/)
  assert.match(scripts['test:demos'], /node --test demos\/tests\/\*\.e2e\.mjs/)
})
