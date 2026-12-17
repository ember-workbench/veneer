// A test of the current output of the rewrite, the JSON edits, the diff and the script reader.
// Each group below runs one function on many inputs. The fixture pinned-output.json keeps a short
// hash of the output of each input, in the order of the inputs. A change to the code must not
// change it. Run with UPDATE_PINNED=1 to write the fixture again.
import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { unifiedDiff } from '../src/diff'
import { keysAt, removeProperty, setProperty } from '../src/json'
import { rewriteModule, type ModuleOptions } from '../src/module'
import { codeOnly, namedImports, occurrences, removeSpecifiers, wholeLines } from '../src/script'
import { planString, rewriteTemplate, type Kind, type RewriteOptions } from '../src/template'
import { addVeneerLiterals, hasVeneerLiterals, removeVeneerLiterals } from '../src/vite'
import { atLeast, lowerBound, parseVersion, veneerAlias, veneerAliasVersion } from '../src/version'
import { templateTest, packageJsonTest, viteTest, parseWrittenTest } from '../src/written-tests'

const fixture = fileURLToPath(new URL('fixtures/pinned-output.json', import.meta.url))

/** The output of a function, as text. A thrown error is part of the output. */
function outcome(fn: () => unknown): string {
  try {
    return JSON.stringify(fn()) ?? 'undefined'
  } catch (error) {
    return `throws ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`
  }
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 6)

/** One short hash for each input, in order. */
function digest(inputs: readonly (() => unknown)[]): string {
  return inputs.map(input => hash(outcome(input))).join('')
}

function product3(
  as: readonly string[],
  bs: readonly string[],
  cs: readonly string[],
): [string, string, string][] {
  return as.flatMap(a => bs.flatMap(b => cs.map((c): [string, string, string] => [a, b, c])))
}

const GAPS = ['', ' ', '  ', '\n', ' \n  ']

// -- templates -------------------------------------------------------------------------------

const TEMPLATES: string[] = [
  '',
  'text only',
  '{{foo (array 1 2 3)}}',
  '{{foo (array)}}',
  '{{foo (array 1)}} {{bar (array (array 1) (array 2 3))}}',
  '{{foo (hash a=1 b=2)}}',
  '{{foo (hash)}}',
  '{{foo (hash a=(hash b=1) c=(array 1 (hash d=2)))}}',
  '{{foo (hash a=1 a=2)}}',
  '{{foo (hash "a.b"=1)}}',
  '{{foo (hash a:b=1)}}',
  '{{foo (hash a=1 1)}}',
  '{{foo (array 1 a=2)}}',
  '{{foo (array a b) (hash c=d)}}\n{{foo (array\n  a\n  b\n)}}',
  '{{foo (hash\n  a=1\n  b=2\n)}}',
  '{{foo (hash a =1)}}',
  '{{foo (hash a= 1)}}',
  '{{foo (hash a=\n 1)}}',
  '{{array 1 2}}',
  '{{array}}',
  '{{hash}}',
  '{{hash a=1}}',
  '{{{hash a=1}}}',
  '{{{array 1}}}',
  '{{~hash a=1~}}',
  '{{~array 1 ~}}',
  '<div class={{array 1 2}}></div>',
  '<div class={{hash a=1}}></div>',
  '<div class="x {{hash a=1}}"></div>',
  '<div class={{hash}}></div>',
  '<div class={{array}}></div>',
  '<Foo @a={{array 1 (hash b=2)}} @c={{hash d=(array 1)}} />',
  '<Foo @a={{hash a=1 }} />',
  '<Foo @a={{hash a=1\n}} />',
  '<Foo @a={{{hash a=1}}} />',
  '{{#let 1 as |array|}}{{foo (array 1)}}{{/let}}',
  '{{#let 1 as |hash|}}{{foo (hash a=1)}}{{/let}}',
  '{{#let 1 as |concat|}}{{foo (concat "a" b)}}{{/let}}',
  '<Foo as |array hash|>{{foo (array 1) (hash a=1)}}</Foo>',
  '{{foo array}} {{foo hash}} {{foo.array}} {{array.x}} {{this.array}} {{@array}}',
  '<array></array><hash></hash>',
  '{{#if (array 1)}}x{{else}}y{{/if}}',
  '{{#each (array 1 2) as |x|}}{{x}}{{/each}}',
  '<div {{on "click" (array 1)}}></div>',
  '{{foo (array 1 2)~}}',
  '{{foo (array "a b" \'c\' 1.5 true null undefined)}}',
  '{{foo (hash a="x y" b=\'z\' c=1.5)}}',
  '{{!-- (array 1) --}} {{foo (array 1)}}',
  '<!-- {{array 1}} -->',
  '{{foo (array 1 )}}',
  '{{foo ( array 1)}}',
  '{{foo (array  1  2)}}',
  '{{foo (hash a=1  b=2)}}',
  '{{foo (hash  a=1)}}',
  '{{foo (hash a=1 )}}',
  '{{foo (hash a=1\n  )}}',
  '{{foo (hash a=1 b=2 ) }}',
  '{{foo (array 1\n2)}}',
  '{{foo (concat)}}',
  '{{foo (concat a=1)}}',
  '{{foo (concat "a" a=1)}}',
  '{{foo (concat "a")}}',
  '{{foo (concat a)}}',
  '{{concat "a" b}}',
  '{{concat "a" b }}',
  '{{{concat "a" b}}}',
  '{{~concat "a" b~}}',
  '{{concat}}',
  '<div class={{concat "a" b}}></div>',
  '<div class="a {{concat "b" c}}"></div>',
  '{{foo (concat "a" (concat "b" c))}}',
  '{{foo (concat "a" (array 1))}}',
  '{{foo (array (concat "a" b))}}',
  '{{foo (hash a=(concat "a" b))}}',
  '{{foo (concat "a\\"b" c)}}',
  '{{foo (concat "a`b" c)}}',
  '{{foo (concat "a${b" c)}}',
  '{{foo (concat "a\\\\" c)}}',
  "{{foo (concat 'a' b)}}",
  '{{foo (concat "" b)}}',
  '{{foo (concat "a" "b")}}',
  '{{foo (concat "a" "b" c)}}',
  '{{foo (concat a "b" "c")}}',
  '{{foo (concat a "b" c "d")}}',
  '{{foo (concat a b)}}',
  '{{foo (concat 1 "a")}}',
  '{{foo (concat "a" b c "d" e)}}',
  '{{foo (concat\n  "a"\n  b\n)}}',
  '{{foo (concat "a" b) (concat c d)}}',
  '{{foo (array 1',
  '{{foo (',
  '{{#if}}',
  '<div',
  '{{foo bar=}}',
]

for (const open of GAPS) {
  for (const middle of GAPS) {
    for (const close of GAPS) {
      for (const parts of [
        ['"a"', 'b'],
        ['a', '"b"'],
        ['"a"', '"b"'],
        ['a', 'b'],
        ['"a"', 'b', '"c"'],
        ['"a"', 'b', 'c'],
        ['a', '"b"', '"c"', 'd'],
        ['"a"'],
        ['a'],
      ]) {
        const gaps = [open, ...parts.slice(1).map(() => middle)]
        const call = `concat${gaps.map((gap, index) => `${gap || ' '}${parts[index]}`).join('')}`
        // Concat with a gap that can be empty only after a string: "a"b is not valid, so a
        // gap of "" is a space.
        TEMPLATES.push(`{{foo (${call}${close})}}`, `{{${call}${close}}}`)
      }
    }
  }
}
for (const [open, between, close] of product3(GAPS, GAPS, GAPS)) {
  TEMPLATES.push(
    `{{foo (array${open || ' '}a${between || ' '}b${close})}}`,
    `{{foo (hash${open || ' '}a${between}=${close}1${between || ' '}b=2${close})}}`,
    `{{foo (hash${open || ' '}a=1${between || ' '}b${close}=${open}2${between})}}`,
    `{{hash${open || ' '}a=1${between || ' '}b=2${close}}}`,
    `<X @y={{hash${open || ' '}a=1${close}}} />`,
    `<X @y={{array${open || ' '}a${between || ' '}b${close}}} />`,
  )
}

const TEMPLATE_OPTIONS: RewriteOptions[] = [
  {},
  { helpers: new Set<Kind>(['array', 'hash', 'concat']) },
  { helpers: new Set<Kind>(['concat']) },
  { helpers: new Set<Kind>(['array']) },
  { helpers: new Set<Kind>(['hash']) },
  { helpers: new Set<Kind>(['array', 'hash', 'concat']), shadowed: new Set(['array']) },
  { helpers: new Set<Kind>(['array', 'hash', 'concat']), shadowed: new Set(['hash', 'concat']) },
  { helpers: new Set<Kind>(['array', 'hash', 'concat']), shadowed: new Set(['concat']) },
]

// -- modules ---------------------------------------------------------------------------------

const HELPER_IMPORT = "import { array, hash } from '@ember/helper';\n"
const MODULES: string[] = [
  '',
  'export default 1;\n',
  '<template>{{foo (array 1)}}</template>',
  `${HELPER_IMPORT}<template>{{foo (array 1) (hash a=1)}}</template>`,
  `${HELPER_IMPORT}<template>{{foo (array 1)}}</template>`,
  `${HELPER_IMPORT}<template>{{foo (hash a=1)}} {{foo array}}</template>`,
  `${HELPER_IMPORT}<template>{{foo (hash a=1)}} {{#let 1 as |array|}}{{array}}{{/let}}</template>`,
  `import { array } from '@ember/helper';\n<template>{{foo (array 1)}}</template>`,
  `import { hash } from '@ember/helper';\n<template>{{foo (hash a=1)}}</template>`,
  `import { array, hash, concat } from '@ember/helper';\n<template>{{foo (concat "a" b) (array 1)}}</template>`,
  `import { concat } from '@ember/helper';\n<template>{{foo (concat "a" b)}}</template>`,
  `import { array as a, hash } from '@ember/helper';\n<template>{{foo (array 1) (hash a=1)}}</template>`,
  `import {\n  array,\n  hash,\n} from '@ember/helper';\n<template>{{foo (array 1) (hash a=1)}}</template>`,
  `import {\n  array,\n  hash,\n  fn,\n} from '@ember/helper';\n<template>{{foo (array 1) (hash a=1)}} {{fn}}</template>`,
  `import {\n  array,\n  hash } from '@ember/helper';\n<template>{{foo (array 1) (hash a=1)}}</template>`,
  `import { array, fn } from '@ember/helper';\n<template>{{foo (array 1) fn}}</template>`,
  `import { array, fn, hash } from "@ember/helper"\n<template>{{foo (array 1) (hash a=1)}}</template>`,
  `import   {   array ,  hash   }   from '@ember/helper' ;\n<template>{{foo (array 1)}}</template>`,
  `  import { array } from '@ember/helper'; const x = 1;\n<template>{{foo (array 1)}}</template>`,
  `import { array } from '@ember/helper';\nimport { hash } from '@ember/helper';\n<template>{{foo (array 1) (hash a=1)}}</template>`,
  `import { array } from '@ember/helper';\nimport { hash } from '@ember/helper';\n<template>{{foo (array 1) hash}}</template>`,
  `import { array } from 'other';\n<template>{{foo (array 1)}}</template>`,
  `import type { array } from '@ember/helper';\n<template>{{foo (array 1)}}</template>`,
  `// import { array } from '@ember/helper';\n<template>{{foo (array 1)}}</template>`,
  `const s = "import { array } from '@ember/helper'";\n<template>{{foo (array 1)}}</template>`,
  `const array = (...a) => a;\n<template>{{foo (array 1)}}</template>`,
  `function hash() {}\n<template>{{foo (hash a=1)}}</template>`,
  `${HELPER_IMPORT}const x = array(1);\n<template>{{foo (array 1) (hash a=1)}}</template>`,
  `${HELPER_IMPORT}const x = a.array;\n<template>{{foo (array 1) (hash a=1)}}</template>`,
  `${HELPER_IMPORT}// array\nconst x = "hash";\n<template>{{foo (array 1) (hash a=1)}}</template>`,
  `${HELPER_IMPORT}const r = /array[/]/; const q = 4 / 2 / array;\n<template>{{foo (hash a=1)}}</template>`,
  `${HELPER_IMPORT}const t = \`\${array} hash\`;\n<template>{{foo (hash a=1)}}</template>`,
  `${HELPER_IMPORT}<template>{{foo (array 1)}}</template>\n<template>{{foo (hash a=1)}}</template>`,
  `${HELPER_IMPORT}<template>{{foo (array 1)}}</template>\nconst x = 1;\n<template>{{bar array}}</template>`,
  `${HELPER_IMPORT}<template>{{foo (array 1)\n  (hash a=1)}}</template>\n<template>\n  {{foo (hash\n    a=1)}}\n</template>`,
  `${HELPER_IMPORT}class A {\n  <template>{{foo (hash a=1)}} {{#each (array 1) as |x|}}{{x}}{{/each}}</template>\n}`,
  `${HELPER_IMPORT}<template>{{foo (hash a=1) (array 1 (hash b=2) 3)}}</template>`,
  `${HELPER_IMPORT}<template>{{foo (concat "a" b) (concat c d)}}</template>`,
  `${HELPER_IMPORT}<template>{{#let 1 as |hash|}}{{foo (hash a=1)}}{{/let}}{{foo (array 1)}}</template>`,
  `${HELPER_IMPORT}<template>{{foo (array 1}}</template>`,
  `${HELPER_IMPORT}<template>{{foo (hash a=1)}}`,
  `${HELPER_IMPORT}export default class {\n  #x = 1;\n  <template>{{this.#x}}</template>\n}`,
  `${HELPER_IMPORT}const x = [1, 2];\n<template>{{foo (hash a=1)}}</template>`,
  `${HELPER_IMPORT}<template>{{foo (hash a=[1, 2])}}</template>`,
  `${HELPER_IMPORT}<template>{{foo (hash a=1) }} 😀 {{foo (array 1 2)}}</template>`,
  `${HELPER_IMPORT}\n\n  <template>\n    {{foo (hash\n      a=1)}} é {{foo (array 1\n)}}\n  </template>\n`,
  `${HELPER_IMPORT}<template>{{foo (array 1) (hash a=1 a=2) (hash a:b=1) (array 1 a=1)}}</template>`,
  `${HELPER_IMPORT}<template>{{#let (hash a=1) as |h|}}{{h.a}}{{/let}}</template>`,
  `${HELPER_IMPORT}<template>{{hash a=1}} {{foo (array 1)}}</template>`,
  `import Component from '@glimmer/component';\n${HELPER_IMPORT}export default class A extends Component {\n  get x(): number { return 1; }\n  <template>{{foo (array 1)}}</template>\n}\n`,
  '{{foo (array 1)}}',
  '{{foo (hash a=1)}} {{foo (concat "a" b)}}',
  '{{foo (array 1)\n  (hash\n a=1)}}',
  '{{foo (array 1}}',
  '{{hash a=1}}',
]

const MODULE_OPTIONS: ModuleOptions[] = [
  {},
  { removeImports: true },
  { helpers: new Set<Kind>(['array', 'hash', 'concat']) },
  { helpers: new Set<Kind>(['array', 'hash', 'concat']), removeImports: true },
  { helpers: new Set<Kind>(['concat']), removeImports: true },
  { helpers: new Set<Kind>(['hash']), removeImports: true },
  { helpers: new Set<Kind>(['array']), removeImports: true },
]

// -- scripts ---------------------------------------------------------------------------------

const SCRIPTS: string[] = [
  '',
  'const a = 1;',
  '// line comment\nconst a = 1; // another',
  '/* block */ a /* block\nover lines */ b',
  '/* open',
  '// open',
  'const s = "a // b"; const t = \'c /* d */\';',
  'const s = "open\nnext";',
  'const s = "esc \\" quote"; x',
  "const s = 'esc \\' quote'; x",
  'const s = "open',
  'const t = `text ${a + `inner ${b}`} text`; x',
  'const t = `a${`b${`c`}`}d`; x',
  'const t = `open',
  'const t = `open ${a',
  'const t = `a\\`b`; x',
  'const t = `a\\${b}`; x',
  'const t = `${{ a: 1 }.a}`; x',
  'const t = `${(() => { return { b: 1 } })()}`; y',
  'const r = /ab+c/gi; x',
  'const r = /[/]/; x',
  'const r = /a\\/b/; x',
  'const r = /open',
  'const d = a / b / c; x',
  'const d = (a) / b / c; x',
  'const d = a[0] / b / c; x',
  'const d = {} / b / c; x',
  'const d = 4 / 2 / 1; x',
  'return /re/.test(x)',
  'typeof /re/',
  'x = y\n/re/g.exec(z)',
  'if (a) /re/.test(b)',
  'const o = { a: 1, b: { c: 2 } }; x',
  '}\n`a${b}c`',
  'a = `${b}`; c = `${d}`; e',
  'import { a, b } from "x";\nimport c from \'y\';\nexport { a }',
  'foo(/* c */ bar, "baz" /* d */)',
  '"" "" \'\' ``',
  'a.array array (array) array.b b.array\n  .array',
  'a  .  array array',
  '$array array$ _array array_ array',
  'x /= 2; y = z / 2',
  'a ++ / b / c',
  'in /x/ of /y/ new /z/ delete /w/ void /v/ throw /u/ case /t/ do /s/ else /r/ yield /q/ await /p/',
  'a\r\n/* c\r\n*/ b',
  '`\n${a\n}\n`',
]

const IMPORT_SOURCES: string[] = [
  '',
  "import { a } from 'x';",
  'import { a, b as c } from "x"\nconst z = 1',
  "import {\n  a,\n  b,\n} from 'x';",
  "import { a } from 'x'  ;",
  "import  {a}from'x'",
  "import type { a } from 'x';",
  "import a, { b } from 'x';",
  "import * as a from 'x';",
  "import 'x';",
  "// import { a } from 'x';\nimport { b } from 'y';",
  'const s = "import { a } from \'x\'";',
  "x.import { a } from 'x'",
  "import { a } from 'x'\nimport { b, c } from 'y'; import { d } from \"z\";",
  "import { } from 'x';",
  "import { a, , b } from 'x';",
  "import {a,b,c} from 'x'",
  "  import { a } from 'x';  ",
  "import { a,\n b } from 'x'",
  "import { a\n, b } from 'x'",
  "import { a } from 'x\n'",
  "importa { a } from 'x'",
  "import { a } from 'x' import { b } from 'y'",
]

// -- JSON ------------------------------------------------------------------------------------

const JSONS: string[] = [
  '{}',
  '{ }',
  '{\n}',
  '{"a":1}',
  '{"a": 1}',
  '{\n  "a": 1\n}\n',
  '{\n  "a": 1,\n  "b": {}\n}\n',
  '{\n  "a": 1,\n  "b": { }\n}\n',
  '{\n  "a": 1,\n  "b": {\n  }\n}\n',
  '{\n  "name": "x",\n  "dependencies": {\n    "a": "1",\n    "c": "3"\n  }\n}\n',
  '{\n  "name": "x",\n  "dependencies": {\n    "c": "3",\n    "a": "1"\n  },\n  "devDependencies": {\n    "b": "2"\n  }\n}\n',
  '{\n  "name": "x",\n  "devDependencies": {\n    "@veneer-ts/ember": "^0.0.0",\n    "z": "1"\n  },\n  "scripts": {\n    "test:veneer": "t"\n  }\n}\n',
  '{\n  "name": "x",\n  "scripts": {\n    "test:veneer": "t"\n  }\n}\n',
  '{\r\n  "a": 1,\r\n  "b": {\r\n    "c": 2\r\n  }\r\n}\r\n',
  '{\n\t"a": 1,\n\t"b": {\n\t\t"c": 2\n\t}\n}\n',
  '{\n    "a": 1,\n    "b": {\n        "c": 2\n    }\n}',
  '{"a":{"b":{"c":1,"d":[1,2,{"e":"f"}]}},"g":"h\\"i","j":[],"k":[ ],"l":true,"m":null,"n":-1.5e+3}',
  '{\n  "a": [\n    1,\n    2\n  ],\n  "b": "x"\n}\n',
  '{\n  "a": 1,\n  "b": 2,\n  "c": 3\n}\n',
  '{\n  "c": 1,\n  "a": 2\n}\n',
  '{\n  "a": 1\n}\n',
  '[]',
  '[1]',
  '"x"',
  '1',
  'null',
  '{',
  '{"a":',
  '',
]
const JSON_PATHS: string[][] = [
  [],
  ['a'],
  ['b'],
  ['dependencies'],
  ['devDependencies'],
  ['scripts'],
  ['b', 'c'],
  ['x', 'y'],
]
const JSON_KEYS = [
  'a',
  'b',
  'c',
  'z',
  'ember-source',
  'test:veneer',
  'devDependencies',
  '@veneer-ts/ember',
]

function jsonInputs(): (() => unknown)[] {
  const inputs: (() => unknown)[] = []
  for (const text of JSONS) {
    for (const path of JSON_PATHS) {
      inputs.push(() => keysAt(text, path))
      for (const key of JSON_KEYS) {
        inputs.push(() => removeProperty(text, path, key))
        inputs.push(() => setProperty(text, path, key, 'v'))
        inputs.push(() => setProperty(text, path, key, 'v', { after: 'dependencies' }))
        inputs.push(() => setProperty(text, path, key, 'v', { after: 'name' }))
      }
    }
  }
  return inputs
}

// -- diffs -----------------------------------------------------------------------------------

const DIFF_TEXTS: (string | null)[] = [
  null,
  '',
  'a',
  'a\n',
  'a\nb\n',
  'a\nb',
  'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n',
  'a\nb\nc\nd\ne\nf\ng\nh\ni\nj',
  'a\nB\nc\nd\ne\nf\ng\nh\nI\nj\n',
  'x\na\nb\nc\nd\ne\nf\ng\nh\ni\nj\n',
  'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\n',
  'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\nm\nn\no\np\nq\nr\ns\nt\nu\n',
  'a\nb\nc\nX\nd\ne\nf\ng\nh\ni\nj\nk\nl\nm\nn\no\np\nq\nr\nY\nt\nu\n',
  'c\nb\na\n',
  'a\na\na\n',
  'a\n\n\nb\n',
  '\n',
  '\n\n',
  'a\r\nb\r\n',
  'b\na\n',
  'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\n',
  'one\ntwo\nthree\nfour\nFIVE\nsix\nseven\neight\nnine\nten\neleven\ntwelve\n',
  'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\nELEVEN\ntwelve\n',
  'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\n',
  'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\nthirteen',
]

// -- written tests ---------------------------------------------------------------------------

const WRITTEN: (() => unknown)[] = [
  ...[
    { file: 'app/a.hbs', original: '{{foo (array 1)}}\n', changes: [] },
    {
      file: 'a.hbs',
      original: "{{foo `x` 'y'}}\\ ${z}\r\n",
      changes: [{ offset: 2, remove: '', insert: ' ' }],
    },
    {
      file: 'app/c/d.gjs',
      original: "import { array } from '@ember/helper';\n<template>{{foo (array 1)}}</template>\n",
      changes: [
        { offset: 0, remove: "import { array } from '@ember/helper';\n", insert: '' },
        { offset: 50, remove: '', insert: ' ' },
      ],
    },
    {
      file: 'app/d.gts',
      original: 'a\nb',
      changes: [
        { offset: 0, remove: '', insert: ' ' },
        { offset: 2, remove: 'b', insert: 'c' },
      ],
    },
  ].map(input => () => templateTest(input)),
  () => packageJsonTest({ devDependencies: [], script: false }),
  () => packageJsonTest({ devDependencies: ['@veneer-ts/compiler'], script: true }),
  () =>
    packageJsonTest({
      devDependencies: ['@veneer-ts/compiler', '@veneer-ts/ember'],
      emberSource: { field: 'devDependencies', before: '^7.4.2' },
      script: true,
    }),
  () =>
    packageJsonTest({
      devDependencies: ['@veneer-ts/ember'],
      emberSource: { field: 'dependencies', before: '>= 7.0.0 "x"' },
      script: false,
    }),
  () => viteTest({ file: 'vite.config.mjs' }),
  () => viteTest({ file: 'vite.config.ts' }),
  ...[
    templateTest({ file: 'app/a.hbs', original: 'x', changes: [] }),
    templateTest({
      file: 'a.hbs',
      original: 'x y',
      changes: [{ offset: 1, remove: '', insert: ' ' }],
    }),
    templateTest({
      file: 'a.gjs',
      original: 'x y',
      changes: [
        { offset: 1, remove: ' ', insert: '' },
        { offset: 2, remove: '', insert: ' ' },
      ],
    }),
    packageJsonTest({ devDependencies: [], script: false }),
    packageJsonTest({
      devDependencies: ['@veneer-ts/compiler'],
      emberSource: { field: 'devDependencies', before: '^7.4.2' },
      script: true,
    }),
    viteTest({ file: 'vite.config.mjs' }),
    '',
    '// Written by veneer adopt. x\n',
    '// Written by veneer adopt. x\nconst file = "q"\n',
  ].map(text => () => parseWrittenTest(text)),
]

// -- Vite configs ----------------------------------------------------------------------------

const IMPORT = "import { veneerLiterals } from '@veneer-ts/compiler/vite'"
const VITE_CONFIGS: string[] = [
  '',
  'export default {}\n',
  'export default { plugins: [] }\n',
  'export default { plugins: [ ] }\n',
  'export default defineConfig({ plugins: [ember(), babel()] })\n',
  'export default defineConfig({ plugins: [ember(),\n babel()] })\n',
  "import { defineConfig } from 'vite';\nexport default defineConfig({\n  plugins: [\n    ember(),\n    babel(),\n  ],\n});\n",
  'import { defineConfig } from "vite"\r\nexport default defineConfig({\r\n  plugins: [\r\n    ember(),\r\n  ],\r\n})\r\n',
  "import a from 'a'\nimport b from 'b'\n\nexport default { plugins: [\n\n\n  a(),\n] }\n",
  "import a from 'a'\nexport default { plugins: [\n  ] }\n",
  "import a from 'a'\nexport default { plugins: [\n  // comment\n  a(),\n] }\n",
  '#!/usr/bin/env node\nexport default { plugins: [a()] }\n',
  "import a from 'a'\nimport {\n  b,\n  c,\n} from 'bc'\nexport default { plugins: [a()] }",
  "import a, { b } from 'a'; export default { plugins: [a()] }",
  "import 'side-effect'\nexport default { plugins: [a()] }\n",
  "import * as a from 'a'\nexport default { plugins: [a()] }\n",
  "const a = require('a')\nmodule.exports = { plugins: [a()] }\n",
  'export default { plugins: [a()], other: { plugins: [b()] } }\n',
  'export default { plugins: [a()] }\nconst x = { plugins: [b()] }\n',
  '// plugins: [\nexport default { plugins: [a()] }\n',
  "const s = 'plugins: ['\nexport default { plugins: [a()] }\n",
  `${IMPORT}\nexport default { plugins: [veneerLiterals()] }\n`,
  `${IMPORT};\nexport default { plugins: [veneerLiterals(), a()] }\n`,
  `${IMPORT}\nexport default { plugins: [a(), veneerLiterals()] }\n`,
  `${IMPORT}\nexport default { plugins: [\n  veneerLiterals(),\n  a(),\n] }\n`,
  `${IMPORT}\nexport default { plugins: [\n  a(),\n  veneerLiterals(),\n] }\n`,
  `${IMPORT}\nexport default { plugins: [\n  a(),\n  veneerLiterals(),\n  b(),\n] }\n`,
  `${IMPORT}\nexport default { plugins: [\n  veneerLiterals()\n] }\n`,
  `${IMPORT}\nexport default { plugins: [a(),   veneerLiterals( ) ,b()] }\n`,
  `${IMPORT}\nexport default { plugins: [a() , veneerLiterals(), b()] }\n`,
  `${IMPORT}\nexport default { plugins: [a(),\n  veneerLiterals(), // c\n  b()] }\n`,
  `${IMPORT}\nexport default { plugins: [veneerLiterals(), veneerLiterals()] }\n`,
  `${IMPORT}\nexport default { plugins: [veneerLiterals({ a: (1) })] }\n`,
  `${IMPORT}\nexport default { plugins: [veneerLiterals(] }\n`,
  `import { veneerLiterals, other } from '@veneer-ts/compiler/vite'\nexport default { plugins: [veneerLiterals()] }\n`,
  `import {\n  veneerLiterals,\n  other,\n} from '@veneer-ts/compiler/vite'\nexport default { plugins: [veneerLiterals()] }\n`,
  `import { other, veneerLiterals } from "@veneer-ts/compiler/vite";\nexport default { plugins: [veneerLiterals()] }\n`,
  `import { veneerLiterals as v } from '@veneer-ts/compiler/vite'\nexport default { plugins: [v()] }\n`,
  `import { veneerLiterals } from 'other'\nexport default { plugins: [veneerLiterals()] }\n`,
  `${IMPORT}\nexport default { plugins: [a()] }\n`,
  `export default { plugins: [veneerLiterals()] }\n`,
  `// veneerLiterals()\nexport default { plugins: [a()] }\n`,
  `const x = veneerLiterals\nexport default { plugins: [a()] }\n`,
  `${IMPORT}\nconst x = veneerLiterals\nexport default { plugins: [veneerLiterals()] }\n`,
  `${IMPORT}\nexport default { plugins: [veneerLiterals()],\n}\n`,
  `export default { plugins: [a()] \n`,
  `export default { plugins: [ a( }\n`,
]

// -- versions --------------------------------------------------------------------------------

const RANGES: string[] = [
  '^7.1.0',
  '~6.8.0',
  '>=7.0.0',
  '>= 7.0.0',
  '7.x',
  '7.X.x',
  '*',
  'latest',
  '1.2.3 - 2.3.4',
  '^7.0.0 || ^8.0.0',
  '^8 || ^7.2',
  '<5',
  '>5',
  '>=1 <2',
  '<=2',
  'npm:@x/y@^7.4.2',
  'npm:y@7',
  'npm:@veneer-ts/ember-source@7.4.2-veneer.1',
  'npm:@veneer-ts/ember-source@7.5.0-beta.1.veneer.1',
  '=7.1.0',
  '= 7.1.0',
  'v7.1.0',
  '7.1.0-beta.1',
  '',
  ' ^7.1 ',
  'file:../x',
  'git+https://x',
  '7',
  '7.1',
  '^7.x',
  '||',
  '^',
  '>=',
  '^7.0.0 ||',
  '7.1.0-alpha.1 || 7.1.0',
  '7.1.0 || 7.1.0-alpha.1',
  '7.1.0-b || 7.1.0-a',
  '~ 7.1.2',
  '^ 7.1.2',
  '>= 7.1.2 < 8',
  '1.2.3.4',
  '01.02.03',
  '7.1.0+build',
  'npm:@a/b@',
  'npm:a@npm:b@1.0.0',
  'x',
  '^x',
  '>x',
  '<x',
]

const PLAN_TEXTS: (string | null)[][] = [
  ['a', null],
  [null, 'b'],
  ['a', 'b'],
  [null, null],
  ['a'],
  [null],
  ['a', null, 'c'],
  ['a', 'b', 'c', null],
  [null, 'b', null],
]
const VERSION_TEXTS = ['7.1.0', '7.0.9', '7.1.0-beta.1', '7.4.2', '7.4.1', '8.0.0', '6.9.9']
const AT_LEAST: [number, number, number?][] = [
  [7, 1, 0],
  [7, 4, 2],
  [7, 1],
  [8, 0, 0],
  [7, 4, 2],
  [6, 0, 0],
]

// -- the groups ------------------------------------------------------------------------------

const GROUPS: Record<string, readonly (() => unknown)[]> = {
  rewriteTemplate: TEMPLATE_OPTIONS.flatMap(options =>
    TEMPLATES.map(template => () => rewriteTemplate(template, options)),
  ),
  rewriteModule: MODULE_OPTIONS.flatMap(options =>
    MODULES.flatMap(source =>
      ['a.gjs', 'a.gts', 'a.hbs', 'a.js'].map(name => () => rewriteModule(source, name, options)),
    ),
  ),
  codeOnly: SCRIPTS.map(source => () => codeOnly(source)),
  occurrences: SCRIPTS.flatMap(source =>
    ['a', 'array', '$array', 'b'].map(name => () => occurrences(codeOnly(source), name)),
  ),
  namedImports: IMPORT_SOURCES.map(source => () => namedImports(source, codeOnly(source))),
  removeSpecifiers: IMPORT_SOURCES.flatMap(source =>
    [['a'], ['b'], ['a', 'b'], ['c'], ['a', 'b as c'], ['a', 'b', 'c', 'd']].map(
      names => () =>
        namedImports(source, codeOnly(source)).map(statement =>
          removeSpecifiers(source, statement, new Set(names)),
        ),
    ),
  ),
  wholeLines: ['', 'a\nb\nc', '  a  \n b ', 'a b c\n', 'x\n  y  \nz'].flatMap(source =>
    [0, 1, 2, 3, 4, 5, 6].flatMap(start =>
      [start, start + 1, start + 3].map(end => () => wholeLines(source, start, end)),
    ),
  ),
  planString: PLAN_TEXTS.flatMap(texts =>
    GAPS.map(gap => gap || ' ').flatMap(lead =>
      GAPS.flatMap(between =>
        GAPS.map(end => () => {
          const spaces = [lead, ...texts.slice(1).map(() => between), end]
          return planString(texts, spaces)
        }),
      ),
    ),
  ),
  json: jsonInputs(),
  unifiedDiff: DIFF_TEXTS.flatMap(before =>
    DIFF_TEXTS.map(after => () => unifiedDiff('app/x.txt', before, after)),
  ),
  written: WRITTEN,
  versions: [
    ...RANGES.map(range => () => ({
      bound: lowerBound(range),
      parsed: parseVersion(range),
      alias: veneerAliasVersion(range),
    })),
    ...['7.4.2', '7.4.2-beta.1', '6.0.0', '8.0.0-rc.1', '7.1'].map(
      version => () => veneerAlias(version),
    ),
    ...VERSION_TEXTS.flatMap(text =>
      AT_LEAST.map(
        ([major, minor, patch]) =>
          () =>
            atLeast(parseVersion(text)!, major, minor, patch),
      ),
    ),
  ],
  vite: VITE_CONFIGS.flatMap(source =>
    ['vite.config.mjs', 'vite.config.ts'].map(name => () => ({
      has: hasVeneerLiterals(source),
      add: outcome(() => addVeneerLiterals(source, name)),
      remove: outcome(() => removeVeneerLiterals(source, name)),
      addRemove: outcome(() => removeVeneerLiterals(addVeneerLiterals(source, name), name)),
    })),
  ),
}

describe('the output of the rewrite, the JSON edits, the diff and the script reader', () => {
  const current = Object.fromEntries(
    Object.entries(GROUPS).map(([name, inputs]) => [name, digest(inputs)]),
  )
  if (process.env.UPDATE_PINNED) writeFileSync(fixture, `${JSON.stringify(current, null, 1)}\n`)
  const expected = JSON.parse(readFileSync(fixture, 'utf8')) as Record<string, string>
  for (const name of Object.keys(GROUPS)) {
    it(`${name} gives the same output for each input`, () => {
      const got = current[name]!.match(/.{6}/g) ?? []
      const want = (expected[name] ?? '').match(/.{6}/g) ?? []
      const different = got.flatMap((value, index) => (value === want[index] ? [] : [index]))
      expect({ count: got.length, different: different.slice(0, 10) }).toEqual({
        count: want.length,
        different: [],
      })
    })
  }
})
