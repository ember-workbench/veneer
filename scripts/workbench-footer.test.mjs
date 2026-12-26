import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { pagesOf } from './scribe-palette/index.mjs'
import { check } from './workbench-footer/footer.mjs'

test('the Workbench header and footer are current', () => {
  assert.deepEqual(check(fileURLToPath(new URL('..', import.meta.url))), [])
})

test('each page of the site gets the shared header and footer', () => {
  const config = JSON.parse(
    readFileSync(new URL('../workbench-footer.json', import.meta.url), 'utf8'),
  )
  assert.deepEqual(
    pagesOf()
      .map(page => page.url)
      .filter(url => !config.targets[0].pages.includes(url)),
    [],
  )
})
