// A unified diff of two texts, for `--dry-run`. The diff of the lines is Myers' O(ND) diff.

interface Line {
  text: string
  /** `false` for a last line with no newline. */
  newline: boolean
}

type Op = { kind: ' ' | '-' | '+'; line: Line; old: number; new: number }

const CONTEXT = 3

function lines(text: string | null): Line[] {
  if (text === null || text === '') return []
  const parts = text.split('\n')
  const newline = parts.at(-1) === ''
  if (newline) parts.pop()
  return parts.map((part, index) => ({ text: part, newline: newline || index < parts.length - 1 }))
}

const same = (a: Line, b: Line) => a.text === b.text && a.newline === b.newline

interface Search {
  /** A copy of the furthest x of each diagonal, before each step d. */
  trace: number[][]
  offset: number
}

/** `true` when the step to the diagonal k comes down from k + 1, not right from k - 1. */
function comesDown(v: readonly number[], offset: number, d: number, k: number): boolean {
  return k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
}

/** Takes the next step on the diagonal k: down from k + 1, or right from k - 1. */
function startOfStep(v: readonly number[], offset: number, d: number, k: number): number {
  return comesDown(v, offset, d, k) ? v[offset + k + 1]! : v[offset + k - 1]! + 1
}

/** The end of the equal lines from `x` in `a`, on the diagonal k. */
function endOfSame(a: readonly Line[], b: readonly Line[], from: number, k: number): number {
  let x = from
  while (x < a.length && x - k < b.length && same(a[x]!, b[x - k]!)) x += 1
  return x
}

/** The furthest points of the shortest edit paths, step by step. */
function search(a: Line[], b: Line[]): Search {
  const max = a.length + b.length
  const offset = max + 1
  const v = new Array<number>(2 * max + 3).fill(0)
  const trace: number[][] = []
  for (let d = 0; d <= max; d += 1) {
    trace.push([...v])
    for (let k = -d; k <= d; k += 2) {
      const x = endOfSame(a, b, startOfStep(v, offset, d, k), k)
      v[offset + k] = x
      if (x >= a.length && x - k >= b.length) return { trace, offset }
    }
  }
  return { trace, offset }
}

/** The shortest list of operations that changes `a` to `b` (Myers 1986). */
function operations(a: Line[], b: Line[]): Op[] {
  // The search keeps a copy of its points for each step: too much memory for a long new file.
  if (a.length === 0) return b.map((line, index) => ({ kind: '+', line, old: 0, new: index }))
  if (b.length === 0) return a.map((line, index) => ({ kind: '-', line, old: index, new: 0 }))
  return searchedOperations(a, b)
}

/** The operations of the shortest path that the search finds, from its end to its start. */
function searchedOperations(a: Line[], b: Line[]): Op[] {
  const { trace, offset } = search(a, b)
  const ops: Op[] = []
  let x = a.length
  let y = b.length
  for (let d = trace.length - 1; d >= 0; d -= 1) {
    const vd = trace[d]!
    const k = x - y
    const previousK = comesDown(vd, offset, d, k) ? k + 1 : k - 1
    const previousX = vd[offset + previousK]!
    const previousY = previousX - previousK
    while (x > previousX && y > previousY) {
      x -= 1
      y -= 1
      ops.push({ kind: ' ', line: a[x]!, old: x, new: y })
    }
    if (d === 0) continue
    if (x === previousX) {
      y -= 1
      ops.push({ kind: '+', line: b[y]!, old: x, new: y })
    } else {
      x -= 1
      ops.push({ kind: '-', line: a[x]!, old: x, new: y })
    }
  }
  return ops.reverse()
}

/** The hunks: the first and the last place (in `changed`) of each group of near changes. */
function groups(changed: readonly number[]): [number, number][] {
  const found: [number, number][] = []
  let index = 0
  while (index < changed.length) {
    let last = index
    while (last + 1 < changed.length && changed[last + 1]! - changed[last]! <= 2 * CONTEXT)
      last += 1
    found.push([index, last])
    index = last + 1
  }
  return found
}

/** The text of a hunk: its header and its lines. */
function renderHunk(hunk: readonly Op[]): string {
  const oldCount = hunk.filter(op => op.kind !== '+').length
  const newCount = hunk.filter(op => op.kind !== '-').length
  const oldStart = oldCount === 0 ? hunk[0]!.old : hunk[0]!.old + 1
  const newStart = newCount === 0 ? hunk[0]!.new : hunk[0]!.new + 1
  let out = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n`
  for (const op of hunk) {
    out += `${op.kind}${op.line.text}\n`
    if (!op.line.newline) out += '\\ No newline at end of file\n'
  }
  return out
}

/**
 * The unified diff of a file, with `a/` and `b/` before the path. `null` is a file that is not
 * there: a new file, or a removed file. Gives "" when the texts are the same.
 */
export function unifiedDiff(path: string, before: string | null, after: string | null): string {
  if (before === after) return ''
  const ops = operations(lines(before), lines(after))
  const changed = ops.flatMap((op, index) => (op.kind === ' ' ? [] : [index]))
  if (changed.length === 0) return ''
  let out = `--- ${before === null ? '/dev/null' : `a/${path}`}\n`
  out += `+++ ${after === null ? '/dev/null' : `b/${path}`}\n`
  for (const [first, last] of groups(changed)) {
    const from = Math.max(0, changed[first]! - CONTEXT)
    const to = Math.min(ops.length, changed[last]! + CONTEXT + 1)
    out += renderHunk(ops.slice(from, to))
  }
  return out
}
