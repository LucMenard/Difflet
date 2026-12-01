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
  for (const line of patch.split('\n')) {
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
