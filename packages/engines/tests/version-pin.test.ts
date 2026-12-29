import { describe, expect, it, vi } from 'vitest'
import { destroy } from '@ember/destroyable'
import { bootHost, engineClass } from './support/host'

// An app with an ember-source version out of the range: the first engine that Ember builds stops
// with a clear error.
vi.mock('@ember/version', () => ({ VERSION: '7.7.0' }))

describe('an engine on an ember-source version out of the range', () => {
  it('stops at its build, with the version and the range', async () => {
    const host = await bootHost({ modules: { './engines/blog': engineClass('blog') } })
    try {
      expect(() => host.buildChildEngineInstance('blog')).toThrow(
        '@veneer-ts/engines supports ember-source >=7.4.0 <7.7.0. This app has ember-source 7.7.0.',
      )
    } finally {
      destroy(host)
    }
  })
})
