// The draft comments of your review, made from a finding or from lines of the diff. No imports with `@/`: the tests
// run with Node alone.
import type { ConnectorKind, Finding, NewDraft, PrFile } from './api.ts'
import { oldLineOf, placeOf, type DiffRow } from './diff.ts'

/** A fence longer than any run of backticks in the text, so the text can't close it early */
function fenceFor(text: string): string {
  return '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)))
}

/** A finding as a comment on its line; its suggested change only when asked, as plain text */
export function draftFromFinding(finding: Finding, rows: DiffRow[] | undefined, files: PrFile[] | undefined, withSuggestion: boolean): NewDraft {
  const fence = fenceFor(finding.suggestion ?? '')
  const suggestion = withSuggestion && finding.suggestion ? `\n\nSuggested change:\n\n${fence}\n${finding.suggestion}\n${fence}` : ''
  const line = finding.endLine ?? finding.line
  const onLine = !!finding.file && !!line
  return {
    path: onLine ? finding.file : null,
    line: onLine ? line : null,
    oldLine: onLine && rows && line ? oldLineOf(rows, line) : null,
    oldPath: (finding.file && files?.find((x) => x.path === finding.file)?.previousPath) || null,
    body: `**${finding.title}**\n\n${finding.body}${suggestion}`,
    finding: String(finding.id),
  }
}

/** A comment on the rows `from` to `to` of a file's diff (the range ends on `to`) */
export function draftOnRows(file: PrFile, rows: DiffRow[], from: number, to: number, body: string): NewDraft | null {
  const end = placeOf(rows[to])
  if (!end) return null
  // The range starts on its first line that is on the same side as its end: hosts refuse or misplace a range that
  // starts on the other side (a removed line above an added one), so such a range is narrowed to what they take
  let start = null
  for (let i = from; i < to && !start; i++) {
    const place = placeOf(rows[i])
    if (place && place.side === end.side) start = place
  }
  return {
    path: file.path,
    line: end.line,
    side: end.side,
    startLine: start ? start.line : null,
    startSide: start ? end.side : null,
    oldLine: rows[to].kind === 'ctx' ? rows[to].old : null,
    oldPath: file.previousPath,
    body,
    finding: null,
  }
}

/** The lines selected as a suggestion block, in the host's syntax; null when they include a removed line */
export function suggestionFor(kind: ConnectorKind, rows: DiffRow[], from: number, to: number): string | null {
  const picked = rows.slice(from, to + 1)
  if (picked.length === 0 || picked.some((r) => r.kind !== 'add' && r.kind !== 'ctx')) return null
  const code = picked.map((r) => r.text).join('\n')
  const fence = fenceFor(code)
  // GitLab says how many lines above the commented one the suggestion replaces; GitHub takes the comment's range
  const head = kind === 'gitlab' ? `suggestion:-${picked.length - 1}+0` : 'suggestion'
  return `${fence}${head}\n${code}\n${fence}`
}
