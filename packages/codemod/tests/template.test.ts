import { describe, expect, it } from 'vitest'
import { rewriteLiterals } from '@veneer-ts/compiler'
import { rewriteTemplate, TemplateParseError } from '../src/template'

const lines = (text: string) => text.split('\n').length

/** The source with a space at each offset of `padding`: what the Veneer build must give. */
function withSpaces(source: string, padding: readonly number[]): string {
  let result = source
  for (const offset of [...padding].sort((a, b) => b - a)) {
    result = `${result.slice(0, offset)} ${result.slice(offset)}`
  }
  return result
}

// Each case is [name, template before, template after].
const rewrites: [string, string, string][] = [
  ['an array as a param', '{{foo (array 1 2)}}', '{{foo [1, 2]}}'],
  ['an object as a param', '{{foo (hash a=1 b="x")}}', '{{foo { a: 1, b: "x" }}}'],
  ['an empty array', '{{foo (array)}}', '{{foo []}}'],
  ['an empty object', '{{foo (hash)}}', '{{foo {}}}'],
  ['a named param', '{{foo bar=(array 1)}}', '{{foo bar=[1]}}'],
  [
    'the else block of a block',
    '{{#if a}}{{b (array 1)}}{{else}}{{b (array 2)}}{{/if}}',
    '{{#if a}}{{b [1]}}{{else}}{{b [2]}}{{/if}}',
  ],
  [
    'nested calls',
    '{{foo (array (hash a=1) (hash b=(array 2 3)))}}',
    '{{foo [{ a: 1 }, { b: [2, 3] }]}}',
  ],
  [
    'the kinds of value',
    '{{foo (array -1 2.5 true null undefined @arg this.x x.y "s" \'t\')}}',
    '{{foo [-1, 2.5, true, null, undefined, @arg, this.x, x.y, "s", \'t\']}}',
  ],
  [
    'a different helper call as an item',
    '{{foo (array (concat "a" b) (t "x"))}}',
    '{{foo [(concat "a" b), (t "x")]}}',
  ],
  [
    'strings with commas and brackets',
    '{{foo (array "a, b" "]" "}")}}',
    '{{foo ["a, b", "]", "}"]}}',
  ],
  ['an argument of a component', '<Foo @items={{array 1 2}} />', '<Foo @items={{[1, 2]}} />'],
  ['an attribute', '<div data-x={{array 1}}></div>', '<div data-x={{[1]}}></div>'],
  [
    'a block param',
    '{{#each (array 1 2) as |n|}}{{n}}{{/each}}',
    '{{#each [1, 2] as |n|}}{{n}}{{/each}}',
  ],
  [
    'a let block',
    '{{#let (hash title=@post.title) as |post|}}{{post.title}}{{/let}}',
    '{{#let { title: @post.title } as |post|}}{{post.title}}{{/let}}',
  ],
  [
    'a modifier',
    '<button {{on "click" (fn this.go (hash a=1))}}></button>',
    '<button {{on "click" (fn this.go { a: 1 })}}></button>',
  ],
  ['a yield', '{{yield (hash title=(component "x"))}}', '{{yield { title: (component "x") }}}'],
  ['whitespace control', '{{~foo (array 1)~}}', '{{~foo [1]~}}'],
  ['an array on lines of its own', '{{foo (array\n  1\n  2\n)}}', '{{foo [\n  1,\n  2\n]}}'],
  [
    'an object on lines of its own',
    '{{my-comp\n  opts=(hash\n    a=1\n    b=(array 2)\n  )\n}}',
    '{{my-comp\n  opts={\n    a: 1,\n    b: [2]\n  }\n}}',
  ],
  ['a value on the next line', '{{foo (hash a=\n  1)}}', '{{foo { a:\n  1 }}}'],
  ['CRLF line ends', '{{foo (hash\r\n  a=1\r\n)}}', '{{foo {\r\n  a: 1\r\n}}}'],
  ['two spaces before an item', '{{foo (array  1)}}', '{{foo [  1]}}'],
  ['text that is not ASCII', '{{foo (array "é" "😀")}}', '{{foo ["é", "😀"]}}'],
]

describe('rewriteTemplate', () => {
  it.each(rewrites)('rewrites %s', (_name, before, after) => {
    const result = rewriteTemplate(before)
    expect(result.code).toBe(after)
    expect(result.rewritten).toBeGreaterThan(0)
    expect(result.skipped).toEqual([])
  })

  it.each(rewrites)('keeps the line count for %s', (_name, before) => {
    expect(lines(rewriteTemplate(before).code)).toBe(lines(before))
  })

  it.each(rewrites)('gives back the same template in the Veneer build for %s', (_name, before) => {
    const result = rewriteTemplate(before)
    expect(rewriteLiterals(result.code)).toBe(withSpaces(before, result.padding))
    expect(result.padding).toEqual([])
  })

  it('writes an object that is the full mustache with a space after "{{"', () => {
    const before = '<Foo @opts={{hash a=1}} />'
    const result = rewriteTemplate(before)
    expect(result.code).toBe('<Foo @opts={{ { a: 1 } }} />')
    // The Veneer build gives `{{ hash a=1 }}`: Glimmer ignores the two spaces.
    expect(result.padding).toEqual([before.indexOf('hash'), before.indexOf('}}')])
    expect(rewriteLiterals(result.code)).toBe('<Foo @opts={{ hash a=1 }} />')
    expect(rewriteLiterals(result.code)).toBe(withSpaces(before, result.padding))
  })

  it('adds no space where the mustache has one', () => {
    const before = '<Foo @opts={{ hash a=1 }} />'
    const result = rewriteTemplate(before)
    expect(result.code).toBe('<Foo @opts={{ { a: 1 } }} />')
    expect(result.padding).toEqual([])
    expect(rewriteLiterals(result.code)).toBe(before)
  })

  it('writes a full-mustache object on lines of its own', () => {
    const before = '<Foo\n  @opts={{hash\n    a=1\n  }}\n/>'
    const result = rewriteTemplate(before)
    expect(result.code).toBe('<Foo\n  @opts={{ {\n    a: 1\n  } }}\n/>')
    expect(rewriteLiterals(result.code)).toBe(withSpaces(before, result.padding))
    expect(lines(result.code)).toBe(lines(before))
  })

  it('counts each call that it rewrites', () => {
    expect(rewriteTemplate('{{foo (array (hash a=1)) (hash)}}').rewritten).toBe(3)
  })

  it('changes no text outside the calls: comments, HTML, strings and escaped mustaches', () => {
    const before = [
      '{{!-- (array 1) --}}',
      '<!-- (hash a=1) -->',
      '{{! (hash) }}',
      '<p class="(array 1)">(hash a=1) \\{{hash a=1}}</p>',
      '{{foo "(array 1)"}}',
      '  {{foo   (array 1)}}   ',
    ].join('\n')
    const result = rewriteTemplate(before)
    expect(result.code).toBe(before.replace('(array 1)}}   ', '[1]}}   '))
    expect(result.rewritten).toBe(1)
  })

  it('does not change a path that only starts with the name of a helper', () => {
    const before = '{{foo this.array @hash hash.a (arrays 1) (hashes a=1)}}'
    expect(rewriteTemplate(before).code).toBe(before)
  })

  // Each case is [name, template, a part of the reason].
  const skips: [string, string, string][] = [
    ['hash with a positional argument', '{{foo (hash "x" a=1)}}', 'positional argument'],
    ['array with a named argument', '{{foo (array 1 a=2)}}', 'named argument'],
    ['a key with ":"', '{{foo (hash bar:baz=1)}}', 'not a key'],
    ['the same key two times', '{{foo (hash a=1 a=2)}}', 'two times'],
    [
      'a block param with the name of the helper',
      '{{#each this.items as |hash|}}{{foo (hash a=1)}}{{/each}}',
      'block param "hash"',
    ],
    ['a call that is the full mustache in text', '<p>{{array 1 2}}</p>', 'text of the template'],
    ['a full mustache with no arguments', '<Foo @x={{hash}} />', 'no arguments'],
    ['spaces before ")"', '{{foo (array 1 2  )}}', 'does not give back'],
    ['spaces around "="', '{{foo (hash a = 1)}}', 'does not give back'],
    ['a triple-stash', '<Foo @x={{{array 1}}} />', 'triple-stash'],
  ]

  it.each(skips)('skips %s and tells why', (_name, before, reason) => {
    const result = rewriteTemplate(before)
    expect(result.code).toBe(before)
    expect(result.rewritten).toBe(0)
    expect(result.skipped).toHaveLength(1)
    expect(result.skipped[0]!.reason).toContain(reason)
  })

  it('gives the line and the column of a skipped call', () => {
    const result = rewriteTemplate('<p>\n  {{foo (hash "x" a=1)}}\n</p>')
    expect(result.skipped[0]).toMatchObject({ line: 2, column: 9, call: '(hash "x" a=1)' })
  })

  it('skips the calls of a helper that the block params of the template hide', () => {
    // The Veneer compiler stops for each block param "hash" in a template with an object, so
    // the call outside the block stays too.
    const before = '{{foo (hash a=1) (array 1)}}{{#let 1 as |hash|}}{{hash}}{{/let}}'
    const result = rewriteTemplate(before)
    expect(result.code).toBe('{{foo (hash a=1) [1]}}{{#let 1 as |hash|}}{{hash}}{{/let}}')
    expect(result.skipped.map(skip => skip.call)).toEqual(['(hash a=1)'])
  })

  it('skips the calls of a helper that the module hides', () => {
    const result = rewriteTemplate('{{foo (hash a=1) (array 1)}}', {
      shadowed: new Set(['hash']),
    })
    expect(result.code).toBe('{{foo (hash a=1) [1]}}')
    expect(result.skipped[0]!.reason).toContain('module')
  })

  it('rewrites the inner calls of a call that it skips', () => {
    const result = rewriteTemplate('{{foo (hash "x" a=(array 1))}}')
    expect(result.code).toBe('{{foo (hash "x" a=[1])}}')
    expect(result.rewritten).toBe(1)
  })

  it('rewrites only the helpers that it is given', () => {
    const result = rewriteTemplate('{{foo (array 1) (hash a=1)}}', {
      helpers: new Set(['array']),
    })
    expect(result.code).toBe('{{foo [1] (hash a=1)}}')
  })

  it('counts the references to each helper that stay', () => {
    const result = rewriteTemplate('{{foo (array 1) (hash "x") hash.a}}<hash.Foo />')
    expect(result.references).toEqual({ array: 0, hash: 3 })
  })

  it('counts a block param with the name of a helper as a reference', () => {
    // The count is for the import of the helper: a count that is too high keeps the import.
    const result = rewriteTemplate('{{foo (array 1)}}{{#let 1 as |array|}}{{array}}{{/let}}')
    expect(result.references).toEqual({ array: 2, hash: 0 })
  })

  it('stops with a TemplateParseError for a template that Glimmer cannot parse', () => {
    expect(() => rewriteTemplate('{{foo')).toThrow(TemplateParseError)
  })
})

it('rewriteTemplate keeps the "~" of an object that is a full mustache', () => {
  const source = '<Foo @a={{~hash a=1~}} />'
  const result = rewriteTemplate(source)
  expect(result.code).toBe('<Foo @a={{~ { a: 1 } ~}} />')
  expect(rewriteLiterals(result.code)).toBe(withSpaces(source, result.padding))
})

describe('rewriteTemplate with strings', () => {
  const strings = { helpers: new Set(['concat'] as const) }

  // Each case is [name, template before, template after].
  const cases: [string, string, string][] = [
    ['text and a value', '{{foo (concat "Hello " @name "!")}}', '{{foo `Hello ${@name}!`}}'],
    [
      'a full mustache in the text',
      '<h1>{{concat "Hello " @name}}</h1>',
      '<h1>{{`Hello ${@name}`}}</h1>',
    ],
    [
      'an argument value',
      '<Foo @label={{concat @count " items"}} />',
      '<Foo @label={{`${@count} items`}} />',
    ],
    ['two values', '{{foo (concat a b)}}', '{{foo `${a}${b}`}}'],
    ['two strings', '{{foo (concat "a" "b")}}', '{{foo `a${"b"}`}}'],
    ['one string', '{{foo (concat "a")}}', '{{foo `${"a"}`}}'],
    ['a string in single quotes', "{{foo (concat 'a' b)}}", "{{foo `${'a'}${b}`}}"],
    ['a sub-expression value', '{{foo (concat (t "hi") " there")}}', '{{foo `${(t "hi")} there`}}'],
    ['a nested concat', '{{foo (concat "a " (concat "b " c))}}', '{{foo `a ${`b ${c}`}`}}'],
    ['a double quote in the text', '{{foo (concat "say \\"hi\\" " n)}}', '{{foo `say "hi" ${n}`}}'],
    [
      'a backtick and "${" in the text',
      '{{foo (concat "`${x}` " n)}}',
      '{{foo `\\`\\${x}\\` ${n}`}}',
    ],
    ['a backslash in the text', '{{foo (concat "a\\b" n)}}', '{{foo `a\\\\b${n}`}}'],
    ['a value on lines of its own', '{{foo (concat "a" \n  b\n)}}', '{{foo `a${\n  b\n}`}}'],
    ['a newline after a string', '{{foo (concat "a"\n  b)}}', '{{foo `${"a"\n}${ b}`}}'],
    ['a whitespace control', '{{~concat "a" b~}}', '{{~`a${b}`~}}'],
    ['a triple-stash', '{{{concat "<b>" x "</b>"}}}', '{{{`<b>${x}</b>`}}}'],
    ['a block param', '{{#if (concat a)}}x{{/if}}', '{{#if `${a}`}}x{{/if}}'],
  ]

  it.each(cases)('rewrites %s', (_name, before, after) => {
    const result = rewriteTemplate(before, strings)
    expect(result.code).toBe(after)
    expect(result.skipped).toEqual([])
    expect(rewriteLiterals(result.code)).toBe(before)
    expect(lines(result.code)).toBe(lines(before))
  })

  it('rewrites a concat in an array literal, and an array in a template string', () => {
    const result = rewriteTemplate('{{foo (array (concat "#" @id)) (concat (array 1))}}')
    expect(result.code).toBe('{{foo [(concat "#" @id)] (concat [1])}}')
    const both = rewriteTemplate('{{foo (array (concat "#" @id)) (concat (array 1))}}', {
      helpers: new Set(['array', 'hash', 'concat']),
    })
    expect(both.code).toBe('{{foo [`#${@id}`] `${[1]}`}}')
    expect(rewriteLiterals(both.code)).toBe('{{foo (array (concat "#" @id)) (concat (array 1))}}')
  })

  const skips: [string, string, string][] = [
    ['a concat with no arguments', '{{foo (concat)}}', 'no arguments'],
    ['a named argument', '{{foo (concat "a" sep=",")}}', 'named argument'],
    [
      'a block param "concat"',
      '{{#each xs as |concat|}}{{foo (concat "a" b)}}{{/each}}',
      'block param "concat"',
    ],
    ['a newline after "concat"', '{{foo (concat\n"a" b)}}', 'does not give back'],
  ]

  it.each(skips)('skips %s and tells why', (_name, before, reason) => {
    const result = rewriteTemplate(before, strings)
    expect(result.code).toBe(before)
    expect(result.skipped).toHaveLength(1)
    expect(result.skipped[0]!.reason).toContain(reason)
  })

  it('does not rewrite concat without the strings helper', () => {
    expect(rewriteTemplate('{{foo (concat "a" b)}}').code).toBe('{{foo (concat "a" b)}}')
  })
})
