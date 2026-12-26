import { describe, expect, it } from 'vitest'
import {
  addVeneerLiterals,
  hasVeneerLiterals,
  removeVeneerLiterals,
  ViteConfigError,
} from '../src/vite'

// The vite.config.mjs of the Ember app blueprint (Embroider and Vite).
const blueprint = `import { defineConfig } from 'vite';
import { extensions, classicEmberSupport, ember } from '@embroider/vite';
import { babel } from '@rollup/plugin-babel';

export default defineConfig({
  plugins: [
    classicEmberSupport(),
    ember(),
    // extra plugins here
    babel({
      babelHelpers: 'runtime',
      extensions,
    }),
  ],
});
`

describe('addVeneerLiterals', () => {
  it('adds the import after the last import and the plugin before the first plugin', () => {
    expect(addVeneerLiterals(blueprint, 'vite.config.mjs'))
      .toBe(`import { defineConfig } from 'vite';
import { extensions, classicEmberSupport, ember } from '@embroider/vite';
import { babel } from '@rollup/plugin-babel';
import { veneerLiterals } from '@veneer-ts/compiler/vite';

export default defineConfig({
  plugins: [
    veneerLiterals(),
    classicEmberSupport(),
    ember(),
    // extra plugins here
    babel({
      babelHelpers: 'runtime',
      extensions,
    }),
  ],
});
`)
  })

  it('follows the quotes and the semicolons of the imports', () => {
    const source =
      'import { defineConfig } from "vite"\nimport { ember } from "@embroider/vite"\n\nexport default defineConfig({ plugins: [ember()] })\n'
    expect(addVeneerLiterals(source, 'vite.config.ts')).toBe(
      'import { defineConfig } from "vite"\nimport { ember } from "@embroider/vite"\nimport { veneerLiterals } from "@veneer-ts/compiler/vite"\n\nexport default defineConfig({ plugins: [veneerLiterals(), ember()] })\n',
    )
  })

  it('adds the plugin to an empty list', () => {
    const source =
      "import { defineConfig } from 'vite'\nexport default defineConfig({ plugins: [] })\n"
    expect(addVeneerLiterals(source, 'vite.config.js')).toContain('plugins: [veneerLiterals()]')
  })

  it('adds the plugin before a comment at the start of the list', () => {
    const source =
      "import x from 'x'\nexport default {\n  plugins: [\n    // first\n    x(),\n  ],\n}\n"
    expect(addVeneerLiterals(source, 'vite.config.mjs')).toContain(
      '  plugins: [\n    veneerLiterals(),\n    // first\n    x(),\n',
    )
  })

  it('reads only the code: a "plugins: [" in a comment or a string does not count', () => {
    const source =
      "import x from 'x'\n// plugins: [\nconst a = 'plugins: ['\nexport default { plugins: [x()] }\n"
    expect(addVeneerLiterals(source, 'vite.config.mjs')).toContain(
      'plugins: [veneerLiterals(), x()]',
    )
  })

  it('changes nothing when the config has the plugin', () => {
    const added = addVeneerLiterals(blueprint, 'vite.config.mjs')
    expect(addVeneerLiterals(added, 'vite.config.mjs')).toBe(added)
    expect(hasVeneerLiterals(added)).toBe(true)
    expect(hasVeneerLiterals(blueprint)).toBe(false)
  })

  it('finds the plugin after a spread', () => {
    const plugins = 'export default { plugins: [...veneerLiterals(), x()] }\n'
    const source = `import { veneerLiterals } from '@veneer-ts/compiler/vite'\n${plugins}`
    expect(hasVeneerLiterals(source)).toBe(true)
    expect(addVeneerLiterals(source, 'vite.config.mjs')).toBe(source)
    expect(() => addVeneerLiterals(plugins, 'vite.config.mjs')).toThrow(ViteConfigError)
  })

  it('stops when the import goes in a comment', () => {
    const source = "import x from 'x' /* the plugin\n of x */\nexport default { plugins: [x()] }\n"
    expect(() => addVeneerLiterals(source, 'vite.config.mjs')).toThrow(ViteConfigError)
    expect(() => addVeneerLiterals(source, 'vite.config.mjs')).toThrow('Add it by hand')
  })

  it('follows the line ends of a config with no import', () => {
    const source = 'export default {\r\n  plugins: [],\r\n}\r\n'
    expect(addVeneerLiterals(source, 'vite.config.mjs')).toBe(
      "import { veneerLiterals } from '@veneer-ts/compiler/vite'\r\nexport default {\r\n  plugins: [veneerLiterals()],\r\n}\r\n",
    )
  })

  // Each case is [name, config, a part of the message].
  const errors: [string, string, string][] = [
    [
      'no plugins list',
      "import { defineConfig } from 'vite'\nexport default defineConfig({})\n",
      'no "plugins: ["',
    ],
    [
      'two plugins lists',
      "import x from 'x'\nexport default { plugins: [x()], worker: { plugins: [x()] } }\n",
      'two or more',
    ],
    [
      'a CommonJS config',
      "const x = require('x')\nmodule.exports = { plugins: [x()] }\n",
      'CommonJS',
    ],
    [
      'an import of veneerLiterals with no call',
      "import { veneerLiterals } from '@veneer-ts/compiler/vite'\nexport default { plugins: [] }\n",
      'veneerLiterals',
    ],
  ]

  it.each(errors)('stops with a clear error for %s', (_name, source, message) => {
    expect(() => addVeneerLiterals(source, 'vite.config.mjs')).toThrow(ViteConfigError)
    expect(() => addVeneerLiterals(source, 'vite.config.mjs')).toThrow(message)
  })
})

describe('removeVeneerLiterals', () => {
  const configs = [
    blueprint,
    'import { defineConfig } from "vite"\nimport { ember } from "@embroider/vite"\n\nexport default defineConfig({ plugins: [ember()] })\n',
    "import { defineConfig } from 'vite'\nexport default defineConfig({ plugins: [] })\n",
    "import x from 'x'\nexport default {\n  plugins: [\n    // first\n    x(),\n  ],\n}\n",
    'export default { plugins: [] }\n',
  ]

  it.each(configs)('gives back the config from before addVeneerLiterals (%#)', source => {
    expect(
      removeVeneerLiterals(addVeneerLiterals(source, 'vite.config.mjs'), 'vite.config.mjs'),
    ).toBe(source)
  })

  it('removes a plugin with options that is the last item', () => {
    const source =
      "import { veneerLiterals } from '@veneer-ts/compiler/vite'\nexport default { plugins: [x(), veneerLiterals({ importHelpers: true })] }\n"
    expect(removeVeneerLiterals(source, 'vite.config.mjs')).toBe(
      'export default { plugins: [x()] }\n',
    )
  })

  // Each case is the plugins list of a config with the import of veneerLiterals.
  it.each([
    '[a(), mode && veneerLiterals(), b()]',
    '[a(), ...veneerLiterals(), b()]',
    '[wrap(veneerLiterals()), b()]',
    '[veneerLiterals().api, b()]',
  ])('stops for a call that is a part of an item: %s', list => {
    const source = `import { veneerLiterals } from '@veneer-ts/compiler/vite'\nexport default { plugins: ${list} }\n`
    expect(() => removeVeneerLiterals(source, 'vite.config.mjs')).toThrow(ViteConfigError)
    expect(() => removeVeneerLiterals(source, 'vite.config.mjs')).toThrow(
      'the call of veneerLiterals is a part of an item. Remove veneerLiterals from vite.config.mjs by hand.',
    )
  })

  it('stops for an import with two names on one of its lines', () => {
    const source =
      "import {\n  other, veneerLiterals,\n} from '@veneer-ts/compiler/vite'\nexport default { plugins: [veneerLiterals()] }\n"
    expect(() => removeVeneerLiterals(source, 'vite.config.mjs')).toThrow(ViteConfigError)
    expect(() => removeVeneerLiterals(source, 'vite.config.mjs')).toThrow(
      'vite.config.mjs: remove the import of veneerLiterals by hand.',
    )
  })

  it('changes nothing in a config with no plugin', () => {
    expect(removeVeneerLiterals(blueprint, 'vite.config.mjs')).toBe(blueprint)
  })
})
