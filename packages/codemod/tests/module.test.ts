import { describe, expect, it } from 'vitest'
import { transformModule } from '@veneer-ts/compiler'
import { applyChanges } from '../src/changes'
import { rewriteModule, type ModuleResult } from '../src/module'
import { codeOnly } from '../src/script'

function rewritten(result: ModuleResult) {
  if (result.status !== 'rewritten') throw new Error(`status ${result.status}`)
  return result
}

/** The Veneer build of the result must be the source with the changes of the result. */
function expectSafe(source: string, filename: string, result: ModuleResult) {
  const { code, changes } = rewritten(result)
  expect(transformModule(code, filename).code).toBe(applyChanges(source, changes))
}

describe('rewriteModule', () => {
  it('rewrites a .hbs file as one template', () => {
    const source = '<Foo @items={{array 1 2}} />\n'
    const result = rewritten(rewriteModule(source, 'app/templates/a.hbs'))
    expect(result.code).toBe('<Foo @items={{[1, 2]}} />\n')
    expect(result.rewritten).toBe(1)
    expect(result.changes).toEqual([])
  })

  it('gives the spaces of a full-mustache object as changes', () => {
    const source = '<Foo @opts={{hash a=1}} />\n'
    const result = rewriteModule(source, 'a.hbs')
    expect(rewritten(result).changes).toEqual([
      { offset: 13, remove: '', insert: ' ' },
      { offset: 21, remove: '', insert: ' ' },
    ])
    expectSafe(source, 'a.hbs', result)
  })

  it('keeps a call of a name that the module has only after a spread', () => {
    const source = 'const f = (...hash) => <template>{{foo (hash a=1)}}</template>\n'
    const result = rewriteModule(source, 'a.gjs')
    expect(result).toMatchObject({ status: 'unchanged' })
    if (result.status !== 'unchanged') return
    expect(result.skipped.map(skip => skip.reason)).toEqual([
      'the module binds "hash" to a different value: a literal needs the hash helper',
    ])
  })

  it('rewrites only the text of each <template> of a .gjs module', () => {
    const source = [
      "const items = ['(array 1)']",
      'export const A = <template>{{foo (array 1)}}</template>',
      'export class B {',
      '  <template>{{foo (hash a=1)}}</template>',
      '}',
      '',
    ].join('\n')
    const result = rewriteModule(source, 'a.gjs')
    expect(rewritten(result).code).toBe(
      source.replace('{{foo (array 1)}}', '{{foo [1]}}').replace('(hash a=1)', '{ a: 1 }'),
    )
    expectSafe(source, 'a.gjs', result)
  })

  it('keeps the types of a .gts module', () => {
    const source = [
      "import type { TOC } from '@ember/component/template-only'",
      'interface Signature { Args: { n: number } }',
      'export default <template>{{yield (hash n=@n)}}</template> satisfies TOC<Signature>',
      '',
    ].join('\n')
    const result = rewriteModule(source, 'a.gts')
    expect(rewritten(result).code).toContain('{{yield { n: @n }}}')
    expectSafe(source, 'a.gts', result)
  })

  describe('the import of the helpers', () => {
    const component = (imports: string, body = '{{foo (array 1) (hash a=1)}}') =>
      `${imports}\n\nexport default <template>${body}</template>\n`

    it('removes an import that no use needs, when removeImports is set', () => {
      const source = component("import { array, hash } from '@ember/helper';")
      const result = rewritten(rewriteModule(source, 'a.gjs', { removeImports: true }))
      expect(result.code).toBe('\nexport default <template>{{foo [1] { a: 1 }}}</template>\n')
      expect(result.removedImports).toEqual(['array', 'hash'])
      expect(result.changes).toEqual([
        { offset: 0, remove: "import { array, hash } from '@ember/helper';\n", insert: '' },
      ])
      expectSafe(source, 'a.gjs', result)
    })

    it('keeps the import when removeImports is not set (an Ember before 7.1)', () => {
      const source = component("import { array, hash } from '@ember/helper';")
      const result = rewritten(rewriteModule(source, 'a.gjs'))
      expect(result.code).toContain("import { array, hash } from '@ember/helper';")
      expect(result.removedImports).toEqual([])
      expectSafe(source, 'a.gjs', result)
    })

    it('removes only the specifiers of the helpers', () => {
      const source = component(
        "import { fn, array, hash } from '@ember/helper'",
        '{{foo (array 1) (hash a=(fn this.x))}}',
      )
      const result = rewritten(rewriteModule(source, 'a.gjs', { removeImports: true }))
      expect(result.code.split('\n')[0]).toBe("import { fn } from '@ember/helper'")
      expectSafe(source, 'a.gjs', result)
    })

    it('removes the lines of the specifiers of an import on lines of its own', () => {
      const source = component(
        "import {\n  array,\n  fn,\n  hash,\n} from '@ember/helper';",
        '{{foo (array 1) (hash a=(fn this.x))}}',
      )
      const result = rewritten(rewriteModule(source, 'a.gjs', { removeImports: true }))
      expect(result.code.startsWith("import {\n  fn,\n} from '@ember/helper';\n")).toBe(true)
      expectSafe(source, 'a.gjs', result)
    })

    it('keeps the import of a helper that a template still uses', () => {
      const source = component(
        "import { array, hash } from '@ember/helper';",
        '{{foo (array 1) (hash "x" a=1)}}',
      )
      const result = rewritten(rewriteModule(source, 'a.gjs', { removeImports: true }))
      expect(result.code.split('\n')[0]).toBe("import { hash } from '@ember/helper';")
      expect(result.removedImports).toEqual(['array'])
      expectSafe(source, 'a.gjs', result)
    })

    it('keeps the import of a helper that the JavaScript uses', () => {
      const source = component(
        "import { array, hash } from '@ember/helper';\nexport const helpers = { hash };",
      )
      const result = rewritten(rewriteModule(source, 'a.gjs', { removeImports: true }))
      expect(result.code.split('\n')[0]).toBe("import { hash } from '@ember/helper';")
      expectSafe(source, 'a.gjs', result)
    })

    it('does not remove an import of a helper that it did not rewrite', () => {
      const source = component("import { hash } from '@ember/helper';", '{{foo (array 1)}}')
      const result = rewritten(rewriteModule(source, 'a.gjs', { removeImports: true }))
      expect(result.code.split('\n')[0]).toBe("import { hash } from '@ember/helper';")
    })
  })

  describe('a different "array" or "hash" in the module', () => {
    it('skips a helper with an import of a different name', () => {
      const source =
        "import { hash as h } from '@ember/helper';\nexport default <template>{{foo (h a=1) (array 1)}}</template>\n"
      const result = rewritten(rewriteModule(source, 'a.gjs'))
      expect(result.code).toContain('{{foo (h a=1) [1]}}')
    })

    it('skips a helper that the module imports from a different module', () => {
      const source =
        "import { hash } from './my-hash';\nexport default <template>{{foo (hash a=1) (array 1)}}</template>\n"
      const result = rewritten(rewriteModule(source, 'a.gjs'))
      expect(result.code).toContain('{{foo (hash a=1) [1]}}')
      expect(result.skipped).toMatchObject([{ line: 2, column: 32, call: '(hash a=1)' }])
      expect(result.skipped[0]!.reason).toContain('module')
    })

    it('skips a helper that the module declares', () => {
      const source =
        'const array = (...items) => items;\nexport default <template>{{foo (array 1) (hash a=1)}}</template>\n'
      const result = rewritten(rewriteModule(source, 'a.gjs'))
      expect(result.code).toContain('{{foo (array 1) { a: 1 }}}')
    })

    it('skips a helper with a name from a parameter or a destructuring', () => {
      const source =
        'const { hash } = helpers;\nexport default <template>{{foo (hash a=1)}}</template>\n'
      expect(rewriteModule(source, 'a.gjs')).toMatchObject({ status: 'unchanged' })
    })

    it('does not see the name in a comment, a string or a property', () => {
      const source = [
        '// Sort the array. /* hash */',
        "const a = 'array' + \"hash\" + `array ${'hash'}`;",
        'const b = this.array?.hash;',
        'export default <template>{{foo (array 1) (hash a=1)}}</template>',
        '',
      ].join('\n')
      const result = rewritten(rewriteModule(source, 'a.gjs'))
      expect(result.rewritten).toBe(2)
    })
  })

  it('leaves a file that has literals already', () => {
    const source = '{{foo [1]}}\n{{bar (array 2)}}\n'
    expect(rewriteModule(source, 'a.hbs')).toEqual({
      status: 'has-literals',
      kind: 'array',
      line: 1,
      column: 7,
    })
  })

  it('leaves a file with a hash literal: the Veneer build changes it', () => {
    expect(rewriteModule('{{bar (array 2)}}\n{{foo (a=1)}}\n', 'a.hbs')).toEqual({
      status: 'has-literals',
      kind: 'hash',
      line: 2,
      column: 7,
    })
    expect(rewriteModule('<p>{{a=1}}</p>\n', 'a.hbs')).toEqual({
      status: 'has-literals',
      kind: 'hash',
      line: 1,
      column: 4,
    })
  })

  it('leaves a module with a private name in a class template: the Veneer build changes it', () => {
    const source = [
      "import Component from '@glimmer/component';",
      'export default class A extends Component {',
      '  #items = [];',
      '  <template>{{foo (array 1)}}{{#each this.#items as |i|}}{{i}}{{/each}}</template>',
      '}',
      '',
    ].join('\n')
    expect(rewriteModule(source, 'a.gjs')).toEqual({
      status: 'has-literals',
      kind: 'private',
      line: 4,
      column: 38,
    })
  })

  it('gives an error for a private name that is not in a class template', () => {
    const result = rewriteModule('<template>{{this.#items}}</template>\n', 'a.gjs')
    expect(result).toEqual({
      status: 'error',
      message:
        'the Veneer compiler stops at this file: A private name is only in the <template> of a class body. (a.gjs, line 1, column 18)',
    })
  })

  it('gives "unchanged" with the skipped calls when no call changes', () => {
    const result = rewriteModule('{{foo (hash "x" a=1)}}\n', 'a.hbs')
    expect(result).toMatchObject({ status: 'unchanged', skipped: [{ line: 1, column: 7 }] })
  })

  it('gives "unchanged" for a file that is not a template', () => {
    expect(rewriteModule('export const a = 1\n', 'a.js')).toEqual({
      status: 'unchanged',
      skipped: [],
    })
  })

  it('gives an error for a template that Glimmer cannot parse', () => {
    const result = rewriteModule('{{foo (array 1)', 'a.hbs')
    expect(result.status).toBe('error')
  })

  it('gives an error for a module that content-tag cannot parse', () => {
    const result = rewriteModule('export default <template>{{foo (array 1)}}</template', 'a.gjs')
    expect(result.status).toBe('error')
  })

  it('gives an error at the line of the template for a bad template in a module', () => {
    const result = rewriteModule(
      'const a = 1;\nexport default <template>\n{{foo</template>\n',
      'a.gjs',
    )
    expect(result).toMatchObject({ status: 'error' })
    expect(result.status === 'error' && result.message).toContain('line 2')
  })
})

describe('rewriteModule with strings', () => {
  const all = new Set(['array', 'hash', 'concat'] as const)

  it('rewrites a concat of a .hbs file', () => {
    const result = rewritten(
      rewriteModule('<h1>{{concat "Hi " @name}}</h1>\n', 'a.hbs', { helpers: all }),
    )
    expect(result.code).toBe('<h1>{{`Hi ${@name}`}}</h1>\n')
    expect(result.changes).toEqual([])
  })

  it('keeps the import of concat in a .gjs module: the Veneer build needs it', () => {
    const source =
      'import { concat, hash } from \'@ember/helper\';\n\nexport default <template>{{foo (concat "a" (hash b=1))}}</template>\n'
    const result = rewritten(rewriteModule(source, 'a.gjs', { helpers: all, removeImports: true }))
    expect(result.code).toBe(
      "import { concat } from '@ember/helper';\n\nexport default <template>{{foo `a${{ b: 1 }}`}}</template>\n",
    )
    expect(result.removedImports).toEqual(['hash'])
    expectSafe(source, 'a.gjs', result)
  })

  it('skips a concat in a .gjs module with no import of concat', () => {
    const source =
      'import { concat } from \'./my-concat\';\nexport default <template>{{foo (concat "a" b)}}</template>\n'
    const result = rewriteModule(source, 'a.gjs', { helpers: all })
    expect(result).toMatchObject({ status: 'unchanged', skipped: [{ line: 2, column: 32 }] })
    expect(result.status === 'unchanged' && result.skipped[0]!.reason).toContain(
      "import of concat from '@ember/helper'",
    )
  })
})

describe('codeOnly', () => {
  // Each part is [text, kept]. The text of a part that is not kept becomes spaces.
  const blank = (parts: [string, boolean][]) => ({
    source: parts.map(([text]) => text).join(''),
    expected: parts.map(([text, kept]) => (kept ? text : text.replace(/[^\n]/g, ' '))).join(''),
  })

  it('puts spaces in place of comments, strings and the text of template literals', () => {
    const { source, expected } = blank([
      ['a ', true],
      ['// b', false],
      ['\nc ', true],
      ['/* d\ne */', false],
      [' f ', true],
      ["'g'", false],
      [' ', true],
      ['"h \\" i"', false],
      [' ', true],
      ['`j ${', false],
      ['k + ', true],
      ['`l ${', false],
      ['m', true],
      ['}`}', false],
      [' n`', false],
      [' o', true],
    ])
    expect(codeOnly(source)).toBe(expected)
  })

  it('reads a regular expression as text, and a "/" after a value as a division', () => {
    const { source, expected } = blank([
      ['x = ', true],
      ['/array[/]/g', false],
      ['; y = a / b / c', true],
    ])
    expect(codeOnly(source)).toBe(expected)
  })

  it('keeps the newlines', () => {
    expect(codeOnly('`a\nb`\n/* c\nd */').split('\n')).toHaveLength(4)
  })
})
