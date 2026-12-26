import { describe, expect, it } from 'vitest'
import { rewriteLiterals } from '../src/index'

// The scanner before the health refactor (PR 41) read each of these depths with no RangeError in
// Vitest. Its limits in Node alone were 2781, 2499, 6874 and 1874. These depths are a little
// below the limits in Vitest, which has more frames on the stack. A change of the scanner must
// not lower the limits: each level of nesting costs stack frames, so a helper between two
// readers lowers them.
const repeat = (text: string, times: number) => text.repeat(times)

const nested: [string, number, (n: number) => string][] = [
  ['arrays', 2700, n => `{{f ${repeat('[', n)}1${repeat(']', n)}}}`],
  ['objects', 2400, n => `{{f ${repeat('{a: ', n)}1${repeat('}', n)}}}`],
  ['sub-expressions', 6000, n => `{{f ${repeat('(g ', n)}1${repeat(')', n)}}}`],
  ['template strings', 1700, n => `{{f ${repeat('`a ${', n)}1${repeat('}`', n)}}}`],
]

describe('nesting depth of the literal scanner', () => {
  it.each(nested)('reads %s nested at the old limit', (_name, depth, template) => {
    const input = template(depth)
    let error: unknown
    try {
      rewriteLiterals(input)
    } catch (caught) {
      error = caught
    }
    expect(error).toBeUndefined()
  })
})
