import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// Issue #76: Embroider resolves these modules from the host app.
test('the packed Ember add-on exports each app-js module', t => {
  const consumer = mkdtempSync(join(tmpdir(), 'veneer-ember-package-'))
  t.after(() => rmSync(consumer, { recursive: true, force: true }))

  const tarball = join(consumer, 'ember.tgz')
  execFileSync('pnpm', ['pack', '--out', tarball], {
    cwd: new URL('../packages/ember/', import.meta.url),
  })

  const addon = join(consumer, 'node_modules', '@veneer-ts', 'ember')
  mkdirSync(addon, { recursive: true })
  execFileSync('tar', ['-xf', tarball, '-C', addon, '--strip-components=1'])

  const manifest = JSON.parse(readFileSync(join(addon, 'package.json'), 'utf8'))
  const resolve = createRequire(join(consumer, 'index.js')).resolve
  for (const target of Object.values(manifest['ember-addon']['app-js'])) {
    const specifier = `${manifest.name}/${target.slice(2)}`
    assert.equal(resolve(specifier), realpathSync(join(addon, target)))
  }
})
