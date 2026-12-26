import { describe, expect, it } from 'vitest'
import { unifiedDiff } from '../src/diff'

const numbered = (count: number) => Array.from({ length: count }, (_, i) => `line ${i + 1}`)

describe('unifiedDiff', () => {
  it('gives a hunk with three lines of context around a change', () => {
    const before = `${numbered(10).join('\n')}\n`
    const after = before.replace('line 5\n', 'line five\n')
    expect(unifiedDiff('a.hbs', before, after)).toBe(
      [
        '--- a/a.hbs',
        '+++ b/a.hbs',
        '@@ -2,7 +2,7 @@',
        ' line 2',
        ' line 3',
        ' line 4',
        '-line 5',
        '+line five',
        ' line 6',
        ' line 7',
        ' line 8',
        '',
      ].join('\n'),
    )
  })

  it('gives two hunks for two changes that are far apart', () => {
    const before = `${numbered(20).join('\n')}\n`
    const after = before.replace('line 2\n', 'line two\n').replace('line 19\n', 'line nineteen\n')
    const diff = unifiedDiff('a', before, after)
    expect(diff.match(/^@@ .* @@$/gm)).toEqual(['@@ -1,5 +1,5 @@', '@@ -16,5 +16,5 @@'])
  })

  it('gives a new file and a removed file', () => {
    expect(unifiedDiff('t.mjs', null, 'a\nb\n')).toBe(
      '--- /dev/null\n+++ b/t.mjs\n@@ -0,0 +1,2 @@\n+a\n+b\n',
    )
    expect(unifiedDiff('t.mjs', 'a\n', null)).toBe(
      '--- a/t.mjs\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-a\n',
    )
  })

  it('marks a last line with no newline', () => {
    expect(unifiedDiff('a', 'x', 'y')).toBe(
      '--- a/a\n+++ b/a\n@@ -1,1 +1,1 @@\n-x\n\\ No newline at end of file\n+y\n\\ No newline at end of file\n',
    )
  })

  it('gives an empty text for two equal texts', () => {
    expect(unifiedDiff('a', 'x\n', 'x\n')).toBe('')
  })

  it('gives a new file and a removed file of 20,000 lines', () => {
    const text = 'x\n'.repeat(20_000)
    expect(unifiedDiff('t.mjs', null, text)).toBe(
      `--- /dev/null\n+++ b/t.mjs\n@@ -0,0 +1,20000 @@\n${'+x\n'.repeat(20_000)}`,
    )
    expect(unifiedDiff('t.mjs', text, null)).toBe(
      `--- a/t.mjs\n+++ /dev/null\n@@ -1,20000 +0,0 @@\n${'-x\n'.repeat(20_000)}`,
    )
  })

  it('finds the smallest change in a list of inserts and removes', () => {
    const diff = unifiedDiff('a', 'a\nb\nc\nd\n', 'a\nc\nd\ne\n')
    expect(diff).toBe('--- a/a\n+++ b/a\n@@ -1,4 +1,4 @@\n a\n-b\n c\n d\n+e\n')
  })
})
