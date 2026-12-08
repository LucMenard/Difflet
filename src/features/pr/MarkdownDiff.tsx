import { useMemo } from 'react'
import { Markdown } from '@/components/Markdown'
import type { DiffRow } from '@/lib/diff'
import { markdownBlocks } from '@/lib/markdownDiff'
import { cn } from '@/lib/utils'

/** A Markdown file's diff, formatted: added text tinted green, removed text struck through. Comments are made in Source. */
export function MarkdownDiff({ rows }: { rows: DiffRow[] }) {
  const blocks = useMemo(() => markdownBlocks(rows), [rows])
  if (blocks.length === 0) return <p className="px-4 py-3 text-sm text-muted-foreground">No change to show.</p>
  return (
    <div className="flex flex-col gap-1 px-4 py-3">
      {blocks.map((b, i) =>
        b.kind === 'gap' ? (
          <div key={i} className="my-1 border-t border-dashed text-center text-xs text-muted-foreground" aria-label="Lines the diff doesn't show" />
        ) : (
          <div
            key={i}
            aria-label={b.kind === 'add' ? 'Added' : b.kind === 'del' ? 'Removed' : undefined}
            className={cn(
              'rounded-[8px] px-2.5',
              b.kind === 'add' && 'border-l-[3px] border-[var(--add-fg)] bg-[var(--add-bg)]',
              b.kind === 'del' && 'border-l-[3px] border-[var(--del-fg)] bg-[var(--del-bg)] text-muted-foreground line-through',
            )}
          >
            <Markdown text={b.text} />
          </div>
        ),
      )}
      <p className="pt-1 text-xs text-muted-foreground">Switch to Source to comment on a line.</p>
    </div>
  )
}
