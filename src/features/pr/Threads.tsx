import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { useState } from 'react'
import { Markdown } from '@/components/Markdown'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { api, messageOf, type PrDetail, type PrId, type Thread } from '@/lib/api'
import { ago } from '@/lib/dates'
import { openLink } from '@/lib/links'
import { prKey, useSprocketReady } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { showInDiff } from './places'

/** Answers a thread at once, after you read it over */
function ReplyBox({ id, thread, onDone }: { id: PrId; thread: Thread; onDone: () => void }) {
  const queryClient = useQueryClient()
  const [text, setText] = useState('')
  const reply = useMutation({
    mutationFn: () => api.threadReply(id, thread.id, text),
    onSuccess: () => {
      setText('')
      onDone()
      void queryClient.invalidateQueries({ queryKey: ['pr', ...prKey(id)] })
    },
  })
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        reply.mutate()
      }}
    >
      <textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder="Your reply: it is posted at once, for everyone on the pull request"
        aria-label="Your reply"
        className="resize-y rounded-md border bg-background px-2.5 py-2 text-sm outline-none focus:border-ring"
      />
      <div className="flex items-center justify-end gap-2">
        {reply.error && <span className="mr-auto text-xs text-[var(--sev-high)]">{messageOf(reply.error)}</span>}
        <Button type="button" size="xs" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="xs" disabled={!text.trim() || reply.isPending}>
          {reply.isPending && <Spinner />} Reply
        </Button>
      </div>
    </form>
  )
}

function ThreadCard({ id, thread, open }: { id: PrId; thread: Thread; open: boolean }) {
  const explain = useApp((s) => s.explain)
  const ready = useSprocketReady()
  const [replying, setReplying] = useState(false)
  const first = thread.comments[0]
  return (
    <li className="flex flex-col gap-2 border-b px-4 py-3 last:border-b-0">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <button type="button" className="truncate font-mono underline-offset-2 hover:underline" onClick={() => showInDiff(thread.path, thread.line, thread.side)}>
          {thread.path}
          {thread.line ? `:${thread.line}` : ''}
        </button>
        {thread.outdated && <span className="rounded bg-muted px-1.5">outdated</span>}
        {thread.resolved && <span className="rounded bg-muted px-1.5">resolved</span>}
        <div className="ml-auto flex shrink-0 gap-1">
          {ready && (
            <Button size="xs" variant="outline" onClick={() => explain({ kind: 'thread', thread })}>
              Explain
            </Button>
          )}
          {open && (
            <Button size="xs" variant="ghost" onClick={() => setReplying((r) => !r)}>
              Reply
            </Button>
          )}
          {first?.url && (
            <Button size="icon-xs" variant="ghost" title="Open in the browser" aria-label="Open in the browser" onClick={() => openLink(first.url)}>
              <ExternalLink />
            </Button>
          )}
        </div>
      </div>
      {thread.comments.map((c) => (
        <div key={c.id} className="flex flex-col gap-0.5">
          <span className="text-xs">
            <span className="font-medium">{c.author ?? 'someone'}</span> <span className="text-muted-foreground">· {ago(c.createdAt)}</span>
          </span>
          <Markdown text={c.body} />
        </div>
      ))}
      {replying && <ReplyBox id={id} thread={thread} onDone={() => setReplying(false)} />}
    </li>
  )
}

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
            <ThreadCard key={t.id} id={id} thread={t} open={pr.state === 'OPEN'} />
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-sm text-muted-foreground">Every thread is resolved.</p>
      )}
    </section>
  )
}
