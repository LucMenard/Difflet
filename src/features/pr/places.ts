import type { Finding } from '@/lib/api'

/** `file:12`, `file:12–14`, the file alone, or the whole pull request */
export function where(f: Pick<Finding, 'file' | 'line' | 'endLine'>): string {
  if (!f.file) return 'Whole pull request'
  if (!f.line) return f.file
  return f.endLine && f.endLine !== f.line ? `${f.file}:${f.line}–${f.endLine}` : `${f.file}:${f.line}`
}

/** Scrolls the diff to a file's line (FilesAndDiff listens) */
export function showInDiff(path: string, line: number | null) {
  window.dispatchEvent(new CustomEvent('pr-reviewer:show', { detail: { path, line } }))
}
