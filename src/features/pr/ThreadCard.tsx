import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, GripVertical } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Markdown } from '@/components/Markdown'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { dragSource, useDragging } from '@/features/drag/source'
import { api, messageOf, type PrId, type Thread } from '@/lib/api'
import { ago } from '@/lib/dates'
import type { DropTarget } from '@/lib/drag'
import { threadRequest, threadTitle } from '@/lib/fixing'
import { openLink } from '@/lib/links'
import { prKey, useSprocketReady } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { FixAsk } from './Fix'
import { useFixOffer } from './fixOffer'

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
  const ready = !!text.trim() && !reply.isPending
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (ready) reply.mutate()
      }}
    >
      <textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            // Not while it is being posted: the box would go, and what it says with it
            if (!reply.isPending) onDone()
          }
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && ready) {
            e.preventDefault()
            reply.mutate()
          }
        }}
        rows={3}
        readOnly={reply.isPending}
        placeholder="Your reply: it is posted at once, for everyone on the pull request"
        aria-label={`Your reply to ${thread.comments[0]?.author ?? 'this thread'}`}
        className="resize-y rounded-md border bg-background px-2.5 py-2 font-sans text-sm outline-none focus:border-ring"
      />
      <div className="flex items-center justify-end gap-2">
        {reply.error && <span className="mr-auto text-xs text-[var(--sev-high)]">{messageOf(reply.error)}</span>}
        <Button type="button" size="xs" variant="ghost" disabled={reply.isPending} onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="xs" disabled={!ready}>
          {reply.isPending && <Spinner />} Reply
        </Button>
      </div>
    </form>
  )
}

/**
 * A review thread: what people said on a line, in full, and a box to answer. A resolved thread starts folded to its
 * first words. `where` goes first in its heading (the file and line in the Overview; nothing under the line itself).
 */
export function ThreadCard({ id, thread, canReply, where }: { id: PrId; thread: Thread; canReply: boolean; where?: ReactNode }) {
  const explain = useApp((s) => s.explain)
  const ready = useSprocketReady()
  const [replying, setReplying] = useState(false)
  const replyButton = useRef<HTMLButtonElement>(null)
  // Folded or not by your choice; before you choose, a resolved thread is folded
  const [chosen, setChosen] = useState<boolean | null>(null)
  const open = chosen ?? !thread.resolved
  const first = thread.comments[0]
  const others = thread.comments.length - 1
  const link = first?.url && /^https:\/\//i.test(first.url) ? first.url : null
  const key = `thread:${thread.id}`
  const dragging = useDragging(key)
  // Fix, where Sprocket offers it; the form opens first, as a fix costs money and changes the checkout
  const offer = useFixOffer()
  const [fixing, setFixing] = useState(false)
  const fixButton = useRef<HTMLButtonElement>(null)
  const beingFixed = offer?.fix?.item === key
  const askFix = () => {
    setChosen(true)
    setFixing(true)
  }
  // Where it can be dropped: what the buttons of this card do
  const targets = (): DropTarget[] => [
    ...(ready ? [{ id: 'explain', group: 'Sprocket agents', name: 'Explain it', help: 'What it is about and how to answer it', tone: 'agents', run: () => explain({ kind: 'thread', thread }) } satisfies DropTarget] : []),
    ...(ready && offer
      ? [{ id: 'fix', group: 'Sprocket agents', name: 'Ask an agent to fix it', help: 'It changes the checkout: you read the change, then push it', tone: 'agents', off: offer.off, run: askFix } satisfies DropTarget]
      : []),
    ...(canReply
      ? [
          {
            id: 'reply',
            group: 'Thread',
            name: 'Reply',
            help: 'Opens the box to answer it',
            tone: 'review',
            run: () => {
              setChosen(true)
              setReplying(true)
            },
          } satisfies DropTarget,
        ]
      : []),
    ...(link ? [{ id: 'browser', group: 'Thread', name: 'Open in the browser', help: 'On its host', tone: 'plain', run: () => openLink(link) } satisfies DropTarget] : []),
  ]
  return (
    <div className={dragging ? 'flex flex-col gap-2 font-sans opacity-45' : 'flex flex-col gap-2 font-sans'} data-thread={thread.id}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {/* Only the grip drags, so what people wrote can still be selected */}
        <span
          {...dragSource(
            () => ({
              kind: 'item',
              key,
              title: `the thread by ${first?.author ?? 'someone'}`,
              subtitle: `${thread.path}${thread.line ? `:${thread.line}` : ''} · ${others === 0 ? '1 comment' : `${others + 1} comments`}`,
              targets: targets(),
            }),
            link ?? thread.path,
            (grip) => grip.closest('[data-thread]'),
          )}
          title="Drag to explain, fix or reply"
          aria-hidden
          className="-ml-1.5 flex h-5 shrink-0 cursor-grab items-center text-muted-foreground/50 hover:text-foreground active:cursor-grabbing"
        >
          <GripVertical className="size-3.5" />
        </span>
        {where}
        {thread.outdated && <span className="rounded bg-muted px-1.5">outdated</span>}
        {thread.resolved && <span className="rounded bg-muted px-1.5">resolved</span>}
        {beingFixed && <span className="rounded bg-muted px-1.5">being fixed</span>}
        {open && <span>{others === 0 ? '1 comment' : `${others + 1} comments`}</span>}
        {!open && first && (
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium text-foreground">{first.author ?? 'someone'}:</span> {first.body.slice(0, 160)}
            {others > 0 && ` · ${others} more`}
          </span>
        )}
        <div className="ml-auto flex shrink-0 gap-1">
          {(thread.resolved || !open) && (
            <Button size="xs" variant="ghost" aria-expanded={open} onClick={() => setChosen(!open)}>
              {open ? 'Hide' : 'Show'}
            </Button>
          )}
          {ready && (
            <Button size="xs" variant="outline" onClick={() => explain({ kind: 'thread', thread })}>
              Explain
            </Button>
          )}
          {ready && offer && (
            <Button
              ref={fixButton}
              size="xs"
              variant="outline"
              aria-expanded={fixing}
              // Still clickable while a form is open, to close it
              disabled={!!offer.off && !fixing}
              title={offer.off ?? 'Ask an agent of Sprocket to change the code as this thread asks'}
              onClick={() => (fixing ? setFixing(false) : askFix())}
            >
              Fix
            </Button>
          )}
          {canReply && (
            <Button
              ref={replyButton}
              size="xs"
              variant="ghost"
              aria-expanded={replying}
              onClick={() => {
                setChosen(true)
                setReplying((r) => !r)
              }}
            >
              Reply
            </Button>
          )}
          {link && (
            <Button size="icon-xs" variant="ghost" title="Open in the browser" aria-label="Open in the browser" onClick={() => openLink(link)}>
              <ExternalLink />
            </Button>
          )}
        </div>
      </div>
      {open &&
        thread.comments.map((c) => (
          <div key={c.id} className="flex flex-col gap-0.5">
            <span className="text-xs">
              <span className="font-medium">{c.author ?? 'someone'}</span> <span className="text-muted-foreground">· {ago(c.createdAt)}</span>
            </span>
            <Markdown text={c.body} />
          </div>
        ))}
      {fixing && offer && (
        <FixAsk
          offer={offer}
          item={key}
          title={threadTitle(thread)}
          request={(note) => threadRequest(thread, note)}
          onDone={() => {
            setFixing(false)
            fixButton.current?.focus()
          }}
        />
      )}
      {replying && (
        <ReplyBox
          id={id}
          thread={thread}
          onDone={() => {
            setReplying(false)
            // The box goes: the focus returns to where it came from
            replyButton.current?.focus()
          }}
        />
      )}
    </div>
  )
}
