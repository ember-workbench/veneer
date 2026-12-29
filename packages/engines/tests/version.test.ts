import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { VERSION } from '@ember/version'
import {
  assertSupportedEmber,
  checkEmberVersion,
  SUPPORTED_EMBER,
  UnsupportedEmberError,
} from '../src/version'

describe('the ember-source pin', () => {
  it('is the peer dependency range of the package', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { peerDependencies: Record<string, string> }
    expect(manifest.peerDependencies['ember-source']).toBe(SUPPORTED_EMBER)
  })

  it.each(['7.4.0', '7.4.2', '7.5.1', '7.6.99', '7.4.2+7dd361fd'])('accepts %s', version => {
    expect(() => checkEmberVersion(version)).not.toThrow()
  })

  it.each(['7.3.9', '7.7.0', '8.0.0', '6.12.0', '7.5.0-beta.1', '7.4.2-alpha.3', '7.4', 'x', ''])(
    'stops for %s',
    version => {
      expect(() => checkEmberVersion(version)).toThrow(UnsupportedEmberError)
    },
  )

  it('names the version, the range and the private APIs in the error', () => {
    expect(() => checkEmberVersion('7.7.0')).toThrow(
      /@veneer-ts\/engines supports ember-source >=7\.4\.0 <7\.7\.0\. This app has ember-source 7\.7\.0\./,
    )
    expect(() => checkEmberVersion('7.7.0')).toThrow(/@ember\/engine/)
  })

  it('accepts the ember-source of this repo', () => {
    expect(VERSION).toBe('7.4.2')
    expect(() => assertSupportedEmber()).not.toThrow()
  })
})
