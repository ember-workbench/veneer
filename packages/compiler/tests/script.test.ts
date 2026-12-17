import { describe, expect, it } from 'vitest'
import { codeOnly } from '../src/script'

// Each case is [name, source, the source after `codeOnly`]. A space takes the place of each
// character that is not code. A newline and a carriage return stay.
const cases: [string, string, string][] = [
  ['code only', 'let a = 1', 'let a = 1'],
  ['a line comment', 'a // b {\nc', 'a       \nc'],
  ['a line comment at the end', 'a // b', 'a     '],
  ['a block comment', 'a /* { \n } */ b', 'a      \n      b'],
  ['a block comment with no end', 'a /* b', 'a     '],
  ['a double quote string', 'a = "{" + b', 'a =     + b'],
  ['a single quote string', "a = '}' + b", 'a =     + b'],
  ['a string with an escape', 'a = "\\"{" + b', 'a =       + b'],
  ['a string that a newline ends', 'a = "{\nb', 'a =   \nb'],
  ['a template literal', 'a = `{ b` + c', 'a =       + c'],
  ['a template literal with a value', 'a = `x${ {b: 1} }y`', 'a =      {b: 1}    '],
  ['a template literal with an escape', 'a = `\\`{`;', 'a =      ;'],
  ['a template literal with no end', 'a = `{', 'a =   '],
  ['a regular expression', 'a = /[/{]/g;', 'a =        ;'],
  ['a regular expression after return', 'return /{/', 'return    '],
  ['a regular expression with no end', 'a = /{\nb', 'a = /{\nb'],
  [
    'a slash that no regular expression ends, then a regular expression',
    'a = / \n/{/ b',
    'a = / \n    b',
  ],
  [
    'a slash that no regular expression ends, then a regular expression',
    'a = / \n/{/ b',
    'a = / \n    b',
  ],
  ['a division', 'a = b / c { d / e', 'a = b / c { d / e'],
  ['a division after a bracket', 'a = (b) / 2 / c', 'a = (b) / 2 / c'],
  ['a division after a word', 'a = b / c / d', 'a = b / c / d'],
  ['a template value that closes', 'a = `${b}` + { c }', 'a =    b   + { c }'],
  ['a nested template', 'a = `${`{${b}`}`;', 'a =        b    ;'],
  ['a carriage return in a comment', '/* a\r\n b */ x', '    \r\n      x'],
]

describe('codeOnly', () => {
  it.each(cases)('%s', (_name, source, expected) => {
    expect(codeOnly(source)).toBe(expected)
  })
})
