import { useState } from 'react'
import type { PrDetail, PrId } from '@/lib/api'
import { showInDiff } from './places'
import { ThreadCard } from './ThreadCard'

/** Review comments people left on the host: the open ones, the resolved ones folded away */
export function Threads({ id, pr }: { id: PrId; pr: PrDetail }) {
  const [showResolved, setShowResolved] = useState(false)
  if (pr.threads.length === 0) return null
  const open = pr.threads.filter((t) => !t.resolved)
  const resolved = pr.threads.length - open.length
  const shown = showResolved ? pr.threads : open
  return (
    <section aria-labelledby="threads" className="overflow-hidden rounded-lg border">
      <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2">
        <h2 id="threads" className="text-sm font-semibold">
          Threads
        </h2>
        <span className="text-xs text-muted-foreground">
          · {open.length} open{resolved ? `, ${resolved} resolved` : ''}
        </span>
        {resolved > 0 && (
          <button type="button" className="ml-auto text-xs text-muted-foreground hover:text-foreground" onClick={() => setShowResolved((s) => !s)}>
            {showResolved ? 'Hide resolved' : 'Show resolved'}
          </button>
        )}
      </div>
      {shown.length ? (
        <ul>
          {shown.map((t) => (
            <li key={t.id} className="border-b px-4 py-3 last:border-b-0">
              <ThreadCard
                id={id}
                thread={t}
                canReply={pr.state === 'OPEN'}
                where={
                  <button type="button" className="truncate font-mono underline-offset-2 hover:underline" onClick={() => showInDiff(t.path, t.line, t.side)}>
                    {t.path}
                    {t.line ? `:${t.line}` : t.originalLine ? ` (was line ${t.originalLine})` : ''}
                  </button>
                }
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-sm text-muted-foreground">Every thread is resolved.</p>
      )}
    </section>
  )
}
