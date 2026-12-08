// A Markdown file's diff as blocks to render: the lines kept, added and removed, each run of them together. No imports
// with `@/`: the tests run with Node alone.
import type { DiffRow } from './diff.ts'

export interface MarkdownBlock {
  /** `gap`: lines the diff doesn't show, between two hunks */
  kind: 'ctx' | 'add' | 'del' | 'gap'
  text: string
}

/**
 * Each run of rows of one kind becomes one block, rendered on its own: a run is cut where the kind changes, so a list
 * or a code fence that spans a change shows in two parts.
 */
export function markdownBlocks(rows: DiffRow[]): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  let lines: string[] = []
  let kind: MarkdownBlock['kind'] | null = null
  const flush = () => {
    if (kind && kind !== 'gap') blocks.push({ kind, text: lines.join('\n') })
    lines = []
    kind = null
  }
  for (const row of rows) {
    if (row.kind === 'note') continue
    if (row.kind === 'hunk') {
      flush()
      // Not before the first hunk: nothing is hidden above it that the diff would have shown
      if (blocks.length > 0) blocks.push({ kind: 'gap', text: '' })
      continue
    }
    if (row.kind !== kind) flush()
    kind = row.kind
    lines.push(row.text)
  }
  flush()
  return blocks
}
