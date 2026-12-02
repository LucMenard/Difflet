// A file's unified diff, as GitHub gives it in `patch`, read into rows the diff view shows. No imports with `@/`: the
// tests run with Node alone.

export type RowKind = 'hunk' | 'add' | 'del' | 'ctx' | 'note'

export interface DiffRow {
  kind: RowKind
  /** Line number in the base version (deleted and context lines) */
  old: number | null
  /** Line number in the pull request's version (added and context lines): what findings and threads point to */
  new: number | null
  text: string
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/

export function parsePatch(patch: string): DiffRow[] {
  const rows: DiffRow[] = []
  let oldLine = 0
  let newLine = 0
  // GitLab ends a diff with a newline: what follows it is not a line of the file
  const lines = patch.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  for (const line of lines) {
    const hunk = HUNK.exec(line)
    if (hunk) {
      oldLine = Number(hunk[1])
      newLine = Number(hunk[2])
      rows.push({ kind: 'hunk', old: null, new: null, text: line })
    } else if (line.startsWith('+')) {
      rows.push({ kind: 'add', old: null, new: newLine++, text: line.slice(1) })
    } else if (line.startsWith('-')) {
      rows.push({ kind: 'del', old: oldLine++, new: null, text: line.slice(1) })
    } else if (line.startsWith('\\')) {
      // "\ No newline at end of file"
      rows.push({ kind: 'note', old: null, new: null, text: line.slice(2) })
    } else if (rows.length > 0) {
      rows.push({ kind: 'ctx', old: oldLine++, new: newLine++, text: line.startsWith(' ') ? line.slice(1) : line })
    }
  }
  return rows
}

/** A side of the diff: the pull request's version, or the base's (removed lines) */
export type Side = 'new' | 'old'

/** Where a row sits for a comment: a removed line by its base number, any other by its number in the pull request */
export function placeOf(row: DiffRow): { side: Side; line: number } | null {
  if (row.kind === 'del' && row.old !== null) return { side: 'old', line: row.old }
  if ((row.kind === 'add' || row.kind === 'ctx') && row.new !== null) return { side: 'new', line: row.new }
  return null
}

/** The row at a side's line, or -1 when the diff doesn't show it (any more) */
export function rowAt(rows: DiffRow[], side: Side, line: number): number {
  return rows.findIndex((r) => (side === 'old' ? r.kind === 'del' && r.old === line : r.kind !== 'del' && r.new === line))
}

/**
 * The row that shows a side's line, or -1. Unlike `rowAt`, an unchanged line is found by its number in the base too:
 * a thread can be left on that side of it.
 */
export function rowShowing(rows: DiffRow[], side: Side, line: number): number {
  const at = rowAt(rows, side, line)
  return at >= 0 || side === 'new' ? at : rows.findIndex((r) => r.kind === 'ctx' && r.old === line)
}

/** Which hunk a row is in (the index of its `@@` header): a comment's range stays within one */
export function hunkOf(rows: DiffRow[], index: number): number {
  for (let i = index; i >= 0; i--) if (rows[i].kind === 'hunk') return i
  return -1
}

/** A short mark of a file's diff, to tell whether it changed since you viewed it */
export function markOf(patch: string): string {
  let h = 5381
  for (let i = 0; i < patch.length; i++) h = ((h << 5) + h + patch.charCodeAt(i)) | 0
  return `${(h >>> 0).toString(36)}${patch.length.toString(36)}`
}

/** Whether the pull request's version of the file shows `line` in its diff (a finding there is not outdated) */
export function showsLine(rows: DiffRow[], line: number): boolean {
  return rows.some((r) => r.new === line)
}

/** The base version's number of `line` (of the pull request's version) when the line is unchanged; null otherwise */
export function oldLineOf(rows: DiffRow[], line: number): number | null {
  const row = rows.find((r) => r.new === line)
  return row?.kind === 'ctx' ? row.old : null
}

/** The diff's lines around `line` (of the pull request's version), as a short excerpt for an agent's context */
export function excerpt(rows: DiffRow[], line: number, around = 6): string | null {
  const at = rows.findIndex((r) => r.new === line)
  if (at < 0) return null
  const from = Math.max(0, at - around)
  const to = Math.min(rows.length, at + around + 1)
  return rows
    .slice(from, to)
    .filter((r) => r.kind !== 'hunk')
    .map((r) => `${r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : ' '}${r.text}`)
    .join('\n')
}
