import type { Draft, Finding } from '@/lib/api'
import { useApp } from '@/lib/store'

/** `file:12`, `file:12–14`, the file alone, or the whole pull request */
export function where(f: Pick<Finding, 'file' | 'line' | 'endLine'>): string {
  if (!f.file) return 'Whole pull request'
  if (!f.line) return f.file
  return f.endLine && f.endLine !== f.line ? `${f.file}:${f.line}–${f.endLine}` : `${f.file}:${f.line}`
}

/** `line 12`, `lines 10–12`, with `(removed)` for a line of the base version */
export function linesText(d: Pick<Draft, 'line' | 'startLine' | 'side'>): string {
  if (!d.line) return ''
  const removed = d.side === 'old' ? ' (removed)' : ''
  return d.startLine && d.startLine !== d.line ? `lines ${d.startLine}–${d.line}${removed}` : `line ${d.line}${removed}`
}

/** Opens the Files tab on a file's line */
export function showInDiff(path: string, line: number | null, side: Draft['side'] = 'new') {
  useApp.getState().showInDiff(path, line, side)
}
