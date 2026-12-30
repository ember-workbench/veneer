import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { requireGoHealth } from './go-health.mjs'

const { quality } = JSON.parse(readFileSync(new URL('../.skillsaw/config.json', import.meta.url)))
const margin = quality.gate.margin
const go = health => ({ path: 'go', health, min: quality.gate.packages.go })

test('Go health has an effective minimum of 95', () => {
  assert.equal(requireGoHealth({ margin, packages: [go(95)] }), 95)
  assert.throws(
    () => requireGoHealth({ margin, packages: [{ path: 'other', health: 100 }, go(94)] }),
    /94/,
  )
})

test('missing Go threshold inputs fail closed', () => {
  assert.throws(() => requireGoHealth({ packages: [go(94)] }), /margin/)
  assert.throws(
    () => requireGoHealth({ margin, packages: [{ path: 'go', health: 94 }] }),
    /minimum/,
  )
})

test('missing Go health fails', () => {
  for (const packages of [[], [go(null)]]) {
    assert.throws(() => requireGoHealth({ margin, packages }), /missing/)
  }
})
