import { describe, expect, it } from 'vitest'
import { atLeast, lowerBound, parseVersion, veneerAlias, veneerAliasVersion } from '../src/version'

describe('lowerBound', () => {
  const cases: [string, string | null][] = [
    ['7.4.2', '7.4.2'],
    ['~7.4.0', '7.4.0'],
    ['^6.8.1', '6.8.1'],
    ['>=7.1.0 <8.0.0', '7.1.0'],
    ['>= 7.1', '7.1.0'],
    ['7.x', '7.0.0'],
    ['7', '7.0.0'],
    ['v7.2.0', '7.2.0'],
    ['6.8 || ^7.2.0', '6.8.0'],
    ['7.0.0 - 7.4.0', '7.0.0'],
    ['7.1.0-beta.1', '7.1.0-beta.1'],
    ['npm:@veneer-ts/ember-source@7.4.2-veneer.1', '7.4.2'],
    ['npm:@veneer-ts/ember-source@7.5.0-beta.4.veneer.1', '7.5.0-beta.4'],
    ['npm:ember-source@~7.2.0', '7.2.0'],
    // The version of a canary build of ember-source has the commit after "+".
    ['7.5.0-alpha.3+0a1b2c3d', '7.5.0-alpha.3'],
    ['^7.4.2+build.5', '7.4.2'],
    ['*', null],
    ['latest', null],
    ['<7.0.0', null],
    ['workspace:*', null],
    ['file:../ember-source', null],
    ['github:emberjs/ember.js', null],
  ]

  it.each(cases)('gives the lowest version of %j', (range, expected) => {
    const bound = lowerBound(range)
    expect(bound && bound.text).toBe(expected)
  })
})

describe('atLeast', () => {
  it('compares the versions, with a prerelease before its release', () => {
    expect(atLeast(parseVersion('7.1.0')!, 7, 1)).toBe(true)
    expect(atLeast(parseVersion('7.4.2')!, 7, 1)).toBe(true)
    expect(atLeast(parseVersion('8.0.0')!, 7, 1)).toBe(true)
    expect(atLeast(parseVersion('7.0.9')!, 7, 1)).toBe(false)
    expect(atLeast(parseVersion('6.12.0')!, 7, 1)).toBe(false)
    expect(atLeast(parseVersion('7.1.0-beta.1')!, 7, 1)).toBe(false)
    expect(atLeast(parseVersion('7.4.2')!, 7, 4, 2)).toBe(true)
    expect(atLeast(parseVersion('7.4.1')!, 7, 4, 2)).toBe(false)
  })
})

describe('veneerAlias', () => {
  it('names the Veneer build of a version, as ember-source/lib.mjs does', () => {
    expect(veneerAlias('7.4.2')).toBe('npm:@veneer-ts/ember-source@7.4.2-veneer.1')
    expect(veneerAlias('7.5.0-beta.4')).toBe('npm:@veneer-ts/ember-source@7.5.0-beta.4.veneer.1')
  })

  it('reads the ember-source version back from an alias', () => {
    expect(veneerAliasVersion('npm:@veneer-ts/ember-source@7.4.2-veneer.1')).toBe('7.4.2')
    expect(veneerAliasVersion('npm:@veneer-ts/ember-source@7.5.0-beta.4.veneer.3')).toBe(
      '7.5.0-beta.4',
    )
    expect(veneerAliasVersion('~7.4.0')).toBe(null)
  })
})
