import { SourceMap } from 'node:module'
import { describe, expect, it } from 'vitest'
import { LiteralError, transformModule } from '../src/index'

const gjs = [
  "import Component from '@glimmer/component';",
  "const label = 'a [b] {c: 1}';",
  '',
  'export const Tags = <template>',
  '  {{#each [1, 2] as |n|}}{{n}}{{/each}}',
  '</template>;',
  '',
  'export default class Post extends Component {',
  '  get tags() { return [1, 2]; }',
  '  <template><Foo @post={{ { title: @title, tags: this.tags } }} /></template>',
  '}',
  '',
].join('\n')

function errorOf(run: () => unknown): LiteralError {
  try {
    run()
  } catch (error) {
    if (error instanceof LiteralError) return error
    throw error
  }
  throw new Error('expected a LiteralError')
}

describe('transformModule', () => {
  it('rewrites each <template> of a .gjs file and nothing else', () => {
    const result = transformModule(gjs, 'app/components/post.gjs')
    expect(result.changed).toBe(true)
    expect(result.code).toBe(
      gjs
        .replace('{{#each [1, 2] as |n|}}', '{{#each (array 1 2) as |n|}}')
        .replace(
          '{{ { title: @title, tags: this.tags } }}',
          '{{ hash title=@title tags=this.tags }}',
        ),
    )
    // The JavaScript keeps its arrays and strings.
    expect(result.code).toContain("const label = 'a [b] {c: 1}';")
    expect(result.code).toContain('get tags() { return [1, 2]; }')
    expect(result.code.split('\n')).toHaveLength(gjs.split('\n').length)
  })

  it('rewrites a .gts file', () => {
    const source = [
      "import type { TOC } from '@ember/component/template-only';",
      'interface Signature { Args: { items: number[] } }',
      'const List: TOC<Signature> = <template>{{yield [1, 2]}}</template>;',
      'export default List;',
    ].join('\n')
    const result = transformModule(source, 'list.gts')
    expect(result.code).toBe(source.replace('{{yield [1, 2]}}', '{{yield (array 1 2)}}'))
  })

  it('rewrites a whole .hbs file', () => {
    const result = transformModule('<p>[x]</p>\n{{foo [1]}}\n', 'app/templates/index.hbs')
    expect(result).toMatchObject({ code: '<p>[x]</p>\n{{foo (array 1)}}\n', changed: true })
  })

  it('reads the extension before a query', () => {
    expect(transformModule('{{foo [1]}}', 'index.hbs?import').code).toBe('{{foo (array 1)}}')
  })

  it('leaves a file with no literal, and other kinds of file, as they are', () => {
    const plain = 'export default <template>{{this.x}}</template>;\n'
    expect(transformModule(plain, 'x.gjs')).toEqual({
      code: plain,
      changed: false,
      map: null,
      literals: [],
    })
    expect(transformModule('const a = [1, 2]', 'x.js').changed).toBe(false)
    expect(transformModule('{{foo [1]}}', 'x.html').changed).toBe(false)
  })

  it('gives the place of each outer literal', () => {
    const result = transformModule(gjs, 'post.gjs')
    expect(result.literals).toEqual([
      { kind: 'array', line: 5, column: 11 },
      { kind: 'hash', line: 10, column: 27 },
    ])
  })

  it('gives the line and column in the file, not in the template', () => {
    const source =
      "import x from 'y';\n\nexport default <template>\n  {{foo [1,, 2]}}\n</template>;\n"
    const error = errorOf(() => transformModule(source, 'app/bad.gjs'))
    expect(error).toMatchObject({ line: 4, column: 12, filename: 'app/bad.gjs' })
    expect(error.message).toContain('app/bad.gjs, line 4, column 12')
  })

  it('gives a source map that points each part at its place in the source', () => {
    const source =
      "import x from 'y';\nexport default <template>{{foo [1, 2] bar}}</template>;\nx();\n"
    const result = transformModule(source, 'map.gjs')
    expect(result.code).toBe(source.replace('[1, 2]', '(array 1 2)'))
    const map = result.map
    if (!map) throw new Error('expected a source map')
    expect(map).toMatchObject({ version: 3, sources: ['map.gjs'], sourcesContent: [source] })
    const consumer = new SourceMap({ ...map, sourceRoot: '' })
    const origin = (line: number, column: number) => {
      const entry = consumer.findEntry(line, column)
      return 'originalLine' in entry ? [entry.originalLine, entry.originalColumn] : undefined
    }
    // Lines and columns start at 0 here. Line 1 is "export default <template>{{foo ...".
    const generated = result.code.split('\n')[1]!
    expect(origin(1, generated.indexOf('(array'))).toEqual([1, source.split('\n')[1]!.indexOf('[')])
    expect(origin(1, generated.indexOf('bar'))).toEqual([1, source.split('\n')[1]!.indexOf('bar')])
    expect(origin(2, 0)).toEqual([2, 0])
  })
})

describe('the helper import rule', () => {
  // ember-source 7.4.2 has "array" and "hash" as keywords in strict mode, so a .gjs file needs
  // no import by default.
  it('adds no import by default', () => {
    const result = transformModule(gjs, 'post.gjs')
    expect(result.code).not.toContain('@ember/helper')
  })

  it('with importHelpers, imports only the helpers that the module uses', () => {
    const source =
      "import Component from '@glimmer/component';\nexport default <template>{{foo [1]}}</template>;\n"
    const result = transformModule(source, 'x.gjs', { importHelpers: true })
    expect(result.code).toBe(
      "import { array } from '@ember/helper';import Component from '@glimmer/component';\n" +
        'export default <template>{{foo (array 1)}}</template>;\n',
    )
  })

  it('with importHelpers, imports both helpers when the module uses both', () => {
    const source = 'export default <template>{{foo [1] { a: 1 }}}</template>;\n'
    const result = transformModule(source, 'x.gjs', { importHelpers: true })
    expect(
      result.code.startsWith("import { array, hash } from '@ember/helper';export default"),
    ).toBe(true)
  })

  it('with importHelpers, does not import a helper that the module imports', () => {
    const source = [
      "import { fn, hash } from '@ember/helper';",
      'export default <template>{{foo [1] (fn x) { a: 1 }}}</template>;',
      '',
    ].join('\n')
    const result = transformModule(source, 'x.gjs', { importHelpers: true })
    expect(result.code).toBe(
      "import { array } from '@ember/helper';" +
        source.replace('{{foo [1] (fn x) { a: 1 }}}', '{{foo (array 1) (fn x) (hash a=1)}}'),
    )
  })

  it('with importHelpers, adds nothing when the module imports each helper', () => {
    const source = [
      'import {',
      '  array,',
      '  hash,',
      "} from '@ember/helper';",
      'export default <template>{{foo [1] { a: 1 }}}</template>;',
    ].join('\n')
    const result = transformModule(source, 'x.gjs', { importHelpers: true })
    expect(result.code).toBe(source.replace('{{foo [1] { a: 1 }}}', '{{foo (array 1) (hash a=1)}}'))
  })

  it('with importHelpers, puts the import after the leading comments', () => {
    const source = [
      '#!/usr/bin/env node',
      '/// <reference types="ember-source/types" />',
      '/* A header. */',
      'export default <template>{{foo [1]}}</template>;',
    ].join('\n')
    const result = transformModule(source, 'x.gts', { importHelpers: true })
    expect(result.code.split('\n')).toEqual([
      '#!/usr/bin/env node',
      '/// <reference types="ember-source/types" />',
      '/* A header. */',
      "import { array } from '@ember/helper';export default <template>{{foo (array 1)}}</template>;",
    ])
  })

  it('stops when a local name hides a helper that a literal needs', () => {
    const source = [
      "import { hash } from 'rsvp';",
      'export default <template>{{foo { a: 1 }}}</template>;',
    ].join('\n')
    const error = errorOf(() => transformModule(source, 'x.gjs'))
    expect(error.reason).toContain('The local name "hash" hides the hash helper')
    expect(error).toMatchObject({ line: 1, column: 10 })
  })

  it('stops when a declaration at the top of the module hides a helper', () => {
    const source = [
      'export const array = [1];',
      'export default <template>{{foo [1]}}</template>;',
    ].join('\n')
    const error = errorOf(() => transformModule(source, 'x.gjs'))
    expect(error.reason).toContain('The local name "array" hides the array helper')
    expect(error).toMatchObject({ line: 1, column: 14 })
  })

  it('accepts a local name that the literals do not need', () => {
    const source = [
      "import { hash } from 'rsvp';",
      'function digest() { const array = []; return array; }',
      'export default <template>{{foo [1]}}</template>;',
    ].join('\n')
    expect(transformModule(source, 'x.gjs').code).toContain('{{foo (array 1)}}')
  })
})

// ember-source 7.4.2 does not have "concat" as a keyword in strict mode: `keywordNames` in
// node_modules/ember-source/dist/dev/packages/@ember/template-compiler/lib/plugins/
// auto-import-builtins.js has "array" and "hash", but not "concat". So a .gjs or .gts module
// with a template string needs the import, with or without importHelpers.
describe('the concat import rule', () => {
  it('imports concat for a template string with a "${}"', () => {
    const source =
      "import Component from '@glimmer/component';\nexport default <template>{{`Hi ${@name}`}}</template>;\n"
    const result = transformModule(source, 'x.gjs')
    expect(result.code).toBe(
      "import { concat } from '@ember/helper';import Component from '@glimmer/component';\n" +
        'export default <template>{{concat "Hi " @name}}</template>;\n',
    )
    expect(result.literals).toEqual([{ kind: 'template', line: 2, column: 28 }])
  })

  it('imports nothing for a template string with no "${}"', () => {
    const source = 'export default <template>{{foo `Hi`}}</template>;\n'
    expect(transformModule(source, 'x.gts').code).toBe(
      'export default <template>{{foo "Hi"}}</template>;\n',
    )
  })

  it('does not import concat when the module imports it', () => {
    const source = [
      "import { concat, fn } from '@ember/helper';",
      'export default <template>{{`${@a}-${@b}`}}</template>;',
    ].join('\n')
    expect(transformModule(source, 'x.gjs').code).toBe(
      source.replace('{{`${@a}-${@b}`}}', '{{concat @a "-" @b}}'),
    )
  })

  it('imports concat when the module imports it with a different name', () => {
    const source = [
      "import { concat as join } from '@ember/helper';",
      'export default <template>{{`${@a}`}} {{join @b}}</template>;',
    ].join('\n')
    expect(transformModule(source, 'x.gjs').code).toBe(
      "import { concat } from '@ember/helper';" + source.replace('{{`${@a}`}}', '{{concat @a}}'),
    )
  })

  it('with importHelpers, imports concat with the literal helpers', () => {
    const source = 'export default <template>{{foo [`${@a}`] { b: 1 }}}</template>;\n'
    const result = transformModule(source, 'x.gjs', { importHelpers: true })
    expect(result.code).toBe(
      "import { array, concat, hash } from '@ember/helper';" +
        'export default <template>{{foo (array (concat @a)) (hash b=1)}}</template>;\n',
    )
  })

  it('imports concat one time for many templates', () => {
    const source = [
      'export const A = <template>{{`${@a}`}}</template>;',
      'export const B = <template>{{`${@b}`}}</template>;',
    ].join('\n')
    const result = transformModule(source, 'x.gjs')
    expect(result.code.match(/import \{ concat \}/g)).toHaveLength(1)
    expect(result.literals).toEqual([
      { kind: 'template', line: 1, column: 30 },
      { kind: 'template', line: 2, column: 30 },
    ])
  })

  it('adds no import to a .hbs module: concat is a global helper in loose mode', () => {
    expect(transformModule('{{`Hi ${@name}`}}', 'x.hbs').code).toBe('{{concat "Hi " @name}}')
  })

  it('stops when a local name hides the concat helper', () => {
    const source = [
      "import { concat } from 'lodash';",
      'export default <template>{{`${@a}`}}</template>;',
    ].join('\n')
    const error = errorOf(() => transformModule(source, 'x.gjs'))
    expect(error.reason).toContain('The local name "concat" hides the concat helper')
    expect(error).toMatchObject({ line: 1, column: 10 })
  })

  it('stops when a declaration hides the concat helper', () => {
    const source = [
      'function concat(...parts) { return parts.join(""); }',
      'export default <template>{{`${@a}`}}</template>;',
    ].join('\n')
    const error = errorOf(() => transformModule(source, 'x.gjs'))
    expect(error.reason).toContain('The local name "concat" hides the concat helper')
    expect(error).toMatchObject({ line: 1, column: 10 })
  })

  it('accepts a local concat when no template string needs the helper', () => {
    const source = [
      "import { concat } from 'lodash';",
      'export default <template>{{foo `a`}}</template>;',
    ].join('\n')
    expect(transformModule(source, 'x.gjs').code).toContain('{{foo "a"}}')
  })

  it('gives a source map for a template string', () => {
    const source = 'export default <template>{{foo `a${b}c` d}}</template>;\n'
    const result = transformModule(source, 'map.gjs')
    const map = result.map
    if (!map) throw new Error('expected a source map')
    const consumer = new SourceMap({ ...map, sourceRoot: '' })
    const generated = result.code.split('\n')[0]!
    const origin = (column: number) => {
      const entry = consumer.findEntry(0, column)
      return 'originalLine' in entry ? [entry.originalLine, entry.originalColumn] : undefined
    }
    // Line 0 of the result has the import first.
    expect(origin(generated.indexOf(' d}}') + 1)).toEqual([0, source.indexOf(' d}}') + 1])
    expect(origin(generated.indexOf('(concat'))).toEqual([0, source.indexOf('`')])
  })
})

// The import and the declarations of a module, and not the text of a comment or a string.
describe('the import rules and the comments of the module', () => {
  const TEMPLATE = 'export default <template>{{foo `a ${@b}` {c: 1}}}</template>;\n'
  const importOf = (head: string) => {
    const { code } = transformModule(head + TEMPLATE, 'x.gjs')
    return code.includes("import { concat } from '@ember/helper';")
  }

  it('adds the import when only a comment has it', () => {
    expect(importOf("// import { concat } from '@ember/helper'\n")).toBe(true)
    expect(importOf("/* import { concat } from '@ember/helper' */\n")).toBe(true)
  })

  it('reads an import with comments in it', () => {
    const lines =
      "import {\n  hash, // it's the hash\n  concat, /* a; b */\n} from '@ember/helper';\n"
    expect(importOf(lines)).toBe(false)
    expect(importOf("import { hash, /* and */ concat } from /* x */ '@ember/helper';\n")).toBe(
      false,
    )
  })

  it('does not stop for a name in a comment or in a string', () => {
    expect(importOf("// import { hash } from 'rsvp'\n")).toBe(true)
    expect(importOf('/*\nconst hash = 1\n*/\n')).toBe(true)
    expect(importOf('const text = `\nconst hash = 1\n`;\n')).toBe(true)
  })

  it('stops for a local name after an import with no names, and after a type import', () => {
    for (const head of ["import 'side'\n", "import type { A } from 'a';\n"])
      expect(() => importOf(`${head}import hash from 'x'\n`)).toThrow('The local name "hash" hides')
    expect(importOf("import type { hash } from 'x';\n")).toBe(true)
  })
})
