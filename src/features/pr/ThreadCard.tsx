import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, GripVertical } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Markdown } from '@/components/Markdown'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { dragSource, useDragging } from '@/features/drag/source'
import { api, messageOf, type PrId, type Thread } from '@/lib/api'
import { initials, withQuote } from '@/lib/conversation'
import { ago } from '@/lib/dates'
import type { DropTarget } from '@/lib/drag'
import { threadRequest, threadTitle } from '@/lib/fixing'
import { openLink } from '@/lib/links'
import { prKey, useSprocketReady } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { FixAsk } from './Fix'
import { useFixOffer } from './fixOffer'

export type Quote = { who: string | null; text: string }

/** What someone wrote, quoted ahead of your answer, with a button to take it out */
export function QuotePreview({ quote, onRemove }: { quote: Quote; onRemove: () => void }) {
  return (
    <div className="pop flex items-start gap-2">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 border-l-[3px] border-[var(--seg)] py-0.5 pl-2.5 text-xs leading-normal text-muted-foreground">
        <span className="font-semibold">{quote.who ?? 'someone'} wrote</span>
        <span className="line-clamp-3">{quote.text}</span>
      </span>
      <Button type="button" size="xs" variant="ghost" aria-label="Remove the quote" onClick={onRemove}>
        Remove
      </Button>
    </div>
  )
}

/** Answers a thread at once, after you read it over */
function ReplyBox({ id, thread, quote, onQuote, onDone }: { id: PrId; thread: Thread; quote: Quote | null; onQuote: (q: Quote | null) => void; onDone: () => void }) {
  const queryClient = useQueryClient()
  const [text, setText] = useState('')
  const reply = useMutation({
    mutationFn: () => api.threadReply(id, thread.id, withQuote(quote, text)),
    onSuccess: () => {
      setText('')
      onQuote(null)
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
      {quote && <QuotePreview quote={quote} onRemove={() => onQuote(null)} />}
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
        className="resize-y rounded-[10px] border border-transparent bg-background px-2.5 py-2 font-sans text-sm outline-none focus:border-ring"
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
export function ThreadCard({
  id,
  thread,
  canReply,
  where,
  showCode,
  onShowInFiles,
}: {
  id: PrId
  thread: Thread
  canReply: boolean
  where?: ReactNode
  /** The line it is on, as the diff showed it when it was left (in the Conversation; under the line itself it is there) */
  showCode?: boolean
  /** Goes to the line in Files */
  onShowInFiles?: () => void
}) {
  const explain = useApp((s) => s.explain)
  const ready = useSprocketReady()
  const queryClient = useQueryClient()
  const [replying, setReplying] = useState(false)
  const [quote, setQuote] = useState<Quote | null>(null)
  const resolve = useMutation({
    mutationFn: () => api.threadResolve(id, thread.id, !thread.resolved),
    onSuccess: () => {
      // Resolved: it folds; opened again: it unfolds
      setChosen(null)
      void queryClient.invalidateQueries({ queryKey: ['pr', ...prKey(id)] })
    },
  })
  const replyButton = useRef<HTMLButtonElement>(null)
  // Folded or not by your choice; before you choose, a resolved thread is folded
  const [chosen, setChosen] = useState<boolean | null>(null)
  const open = chosen ?? !thread.resolved
  const first = thread.comments[0]
  // The line commented: the last of the hunk GitHub keeps with the first comment
  const codeLine = thread.diffHunk?.split('\n').filter((l) => !l.startsWith('@@')).at(-1) ?? null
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
    ...(ready
      ? [
          {
            id: 'explain',
            name: 'Explain it',
            help: 'What it is about and how to answer it',
            tone: 'agents',
            icon: 'explain',
            sprocket: true,
            run: () => explain({ kind: 'thread', thread }),
          } satisfies DropTarget,
        ]
      : []),
    ...(ready && offer
      ? [
          {
            id: 'fix',
            name: 'Ask an agent to fix it',
            help: 'It changes the checkout: you read the change, then push it',
            tone: 'change',
            icon: 'fix',
            sprocket: true,
            off: offer.off,
            run: askFix,
          } satisfies DropTarget,
        ]
      : []),
    ...(canReply
      ? [
          {
            id: 'reply',
            name: 'Reply',
            help: 'Opens the box to answer it',
            tone: 'review',
            icon: 'reply',
            run: () => {
              setChosen(true)
              setReplying(true)
            },
          } satisfies DropTarget,
        ]
      : []),
    ...(link ? [{ id: 'browser', name: 'Open in the browser', help: 'On its host', tone: 'plain', icon: 'browser', run: () => openLink(link) } satisfies DropTarget] : []),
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
        {/* The Conversation says it in its own pill */}
        {thread.resolved && !onShowInFiles && <span className="rounded bg-muted px-1.5">resolved</span>}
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
          {link && (
            <Button size="icon-xs" variant="ghost" title="Open in the browser" aria-label="Open in the browser" onClick={() => openLink(link)}>
              <ExternalLink />
            </Button>
          )}
        </div>
      </div>
      {open && showCode && codeLine && (
        <div
          className="-mx-4 flex overflow-hidden bg-[color-mix(in_srgb,var(--t-d)_13%,transparent)] py-1 pr-3.5 font-mono text-[length:var(--code-size)] text-[var(--t-d)]"
          title="The line, as the diff showed it then"
        >
          <span className="w-[6ch] shrink-0 pr-2.5 text-right text-muted-foreground">{thread.line ?? thread.originalLine ?? ''}</span>
          <span className="w-3.5 shrink-0">{codeLine[0]}</span>
          <span className="truncate whitespace-pre">{codeLine.slice(1)}</span>
        </div>
      )}
      {open &&
        thread.comments.map((c) => (
          <div key={c.id} className="flex gap-3">
            <Avatar login={c.author} />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex items-center gap-2 text-[0.8125rem]">
                <span className="font-semibold">{c.author ?? 'someone'}</span>
                <span className="text-xs text-muted-foreground">{ago(c.createdAt)}</span>
                {canReply && (
                  <Button
                    size="xs"
                    variant="ghost"
                    className="ml-auto h-6 px-2"
                    title="Quote it in your reply"
                    onClick={() => {
                      setQuote({ who: c.author, text: c.body })
                      setReplying(true)
                    }}
                  >
                    Quote
                  </Button>
                )}
              </span>
              <Markdown text={c.body} />
            </div>
          </div>
        ))}
      {open && (canReply || thread.canResolve || onShowInFiles) && (
        <div className="flex flex-wrap gap-1.5">
          {canReply && (
            <Button ref={replyButton} size="sm" variant="outline" aria-expanded={replying} onClick={() => setReplying((r) => !r)}>
              Reply
            </Button>
          )}
          {thread.canResolve && (
            <Button size="sm" variant="outline" disabled={resolve.isPending} onClick={() => resolve.mutate()}>
              {resolve.isPending && <Spinner />} {thread.resolved ? 'Unresolve' : 'Resolve conversation'}
            </Button>
          )}
          {onShowInFiles && (
            <Button size="sm" variant="ghost" onClick={onShowInFiles}>
              Show in Files
            </Button>
          )}
          {resolve.error && <span className="self-center text-xs text-[var(--sev-high)]">{messageOf(resolve.error)}</span>}
        </div>
      )}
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
          quote={quote}
          onQuote={setQuote}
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

/** A person's two letters in a circle */
export function Avatar({ login }: { login: string | null }) {
  return (
    <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-card text-[0.6875rem] font-semibold shadow-[inset_0_0_0_1px_var(--line)]">
      {initials(login)}
    </span>
  )
}
