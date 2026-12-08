import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, GripVertical } from 'lucide-react'
import { useState } from 'react'
import { Markdown } from '@/components/Markdown'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { dragSource, useDragging } from '@/features/drag/source'
import { api, messageOf, type Note, type PrDetail, type PrId, type Run } from '@/lib/api'
import { badgeOf, convMeta, entries, noteTone, verdictText, withQuote, type ConvFilter, type Entry } from '@/lib/conversation'
import { ago } from '@/lib/dates'
import type { DropTarget } from '@/lib/drag'
import { openLink } from '@/lib/links'
import { prKey, useConnectors, useSprocketReady } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { useFixOffer } from './fixOffer'
import { showInDiff } from './places'
import { Avatar, QuotePreview, ThreadCard, type Quote } from './ThreadCard'

const BADGE_TONE: Record<string, string> = { Agent: 'var(--t-r)', Author: 'var(--t-n)', Reviewer: 'var(--t-n)' }

function Badge({ label }: { label: string }) {
  const tone = BADGE_TONE[label] ?? 'var(--t-n)'
  return (
    <span className="h-[1.125rem] rounded-full px-1.5 text-[0.6875rem] leading-[1.125rem] font-semibold" style={{ color: tone, background: `color-mix(in srgb, ${tone} 14%, transparent)` }}>
      {label}
    </span>
  )
}

/** A line for something done: a dot, who, what, when */
function EventLine({ who, text, at, tone, url }: { who: string | null; text: string; at: string | null; tone: string; url?: string | null }) {
  return (
    <div className="flex items-center gap-2.5 px-2.5 text-xs text-muted-foreground">
      <span aria-hidden className="ml-2.5 size-2 shrink-0 rounded-full" style={{ background: tone }} />
      <span className="min-w-0 flex-1">
        <span className="font-semibold text-foreground">{who ?? 'Someone'}</span> {text}
      </span>
      {url && /^https:\/\//i.test(url) ? (
        <button type="button" className="hover:text-foreground" title="Open in the browser" onClick={() => openLink(url)}>
          {at ? ago(at) : ''}
        </button>
      ) : (
        <span>{at ? ago(at) : ''}</span>
      )}
    </div>
  )
}

/** A comment on the pull request as a whole, or a review's text */
function CommentCard({ note, pr, onQuote }: { note: Note; pr: PrDetail; onQuote: (q: Quote) => void }) {
  const badge = badgeOf(note.author, note.bot, pr)
  const link = note.url && /^https:\/\//i.test(note.url) ? note.url : null
  const key = `note:${note.id}`
  const dragging = useDragging(key)
  // Ask for a change, with the comment as the request: where Sprocket offers it, on an open pull request of the repository
  const ready = useSprocketReady()
  const offer = useFixOffer()
  const changeOffer = ready && pr.state === 'OPEN' && !pr.crossRepository ? offer : null
  const askChange = () => useApp.getState().askChange(pr, false, { words: note.body, from: note.author })
  // Where it can be dropped: what the buttons of this card do
  const targets = (): DropTarget[] => [
    { id: 'quote', name: 'Quote in a reply', help: 'Put the comment above your next comment', tone: 'plain', icon: 'quote', run: () => onQuote({ who: note.author, text: note.body }) },
    ...(changeOffer
      ? [
          {
            id: 'change',
            name: 'Ask for a change',
            help: 'The comment becomes the request sent to the agent',
            tone: 'change',
            icon: 'change',
            sprocket: true,
            off: changeOffer.off,
            run: askChange,
          } satisfies DropTarget,
        ]
      : []),
  ]
  return (
    <div className={cn('flex gap-3 rounded-[14px] bg-muted px-3.5 py-3', dragging && 'opacity-45')} data-note={note.id}>
      {/* Only the grip drags, so what people wrote can still be selected */}
      <span
        {...dragSource(
          () => ({ kind: 'item', key, title: `Comment by ${note.author ?? 'someone'}`, subtitle: note.body.slice(0, 120), targets: targets() }),
          link ?? note.body.slice(0, 200),
          (grip) => grip.closest('[data-note]'),
        )}
        title="Drag to quote it or turn it into a change"
        aria-hidden
        className="-mr-1.5 -ml-1.5 flex h-7 shrink-0 cursor-grab items-center text-muted-foreground/50 hover:text-foreground active:cursor-grabbing"
      >
        <GripVertical className="size-3.5" />
      </span>
      <Avatar login={note.author} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
          <span className="font-semibold">{note.author ?? 'someone'}</span>
          {badge && <Badge label={badge} />}
          {note.kind === 'review' && <span className="text-xs text-muted-foreground">{verdictText(note.state)}</span>}
          <span className="text-xs text-muted-foreground">{ago(note.createdAt)}</span>
          <span className="ml-auto flex gap-0.5">
            <Button size="xs" variant="ghost" className="h-6 px-2" title="Quote it in your comment" onClick={() => onQuote({ who: note.author, text: note.body })}>
              Quote
            </Button>
            {changeOffer && (
              <Button size="xs" variant="ghost" className="h-6 px-2" disabled={!!changeOffer.off} title={changeOffer.off ?? 'Ask an agent for a change, with this comment as the request'} onClick={askChange}>
                Ask for a change
              </Button>
            )}
            {link && (
              <Button size="icon-xs" variant="ghost" className="size-6" title="Open in the browser" aria-label="Open in the browser" onClick={() => openLink(link)}>
                <ExternalLink />
              </Button>
            )}
          </span>
        </span>
        <Markdown text={note.body} />
      </div>
    </div>
  )
}

/** Posts a comment on the pull request at once, outside your review (which waits for Approve or Comment) */
function Composer({ id, pr, quote, onQuote }: { id: PrId; pr: PrDetail; quote: Quote | null; onQuote: (q: Quote | null) => void }) {
  const queryClient = useQueryClient()
  const connectors = useConnectors()
  const login = connectors.data?.find((c) => c.id === pr.connector)?.login ?? null
  const [text, setText] = useState('')
  const post = useMutation({
    mutationFn: () => api.prComment(id, withQuote(quote, text)),
    onSuccess: () => {
      setText('')
      onQuote(null)
      void queryClient.invalidateQueries({ queryKey: ['pr', ...prKey(id)] })
    },
  })
  const ready = !!text.trim() && !post.isPending
  return (
    <form
      className="flex gap-3 rounded-[14px] bg-muted px-3.5 py-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (ready) post.mutate()
      }}
    >
      <Avatar login={login} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {quote && <QuotePreview quote={quote} onRemove={() => onQuote(null)} />}
        <textarea
          id="conversation-comment"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && ready) {
              e.preventDefault()
              post.mutate()
            }
          }}
          rows={2}
          readOnly={post.isPending}
          placeholder="Leave a comment…"
          aria-label="Leave a comment"
          className="w-full resize-y rounded-[10px] border border-transparent bg-card px-3 py-2.5 font-sans text-[0.8125rem] leading-normal outline-none focus:border-ring"
        />
        <div className="flex items-center gap-2">
          <span className={cn('flex-1 text-xs', post.error ? 'text-[var(--sev-high)]' : 'text-muted-foreground')}>
            {post.error ? messageOf(post.error) : 'Posted right away on the pull request, outside your pending review'}
          </span>
          <Button type="submit" size="sm" disabled={!ready} title="Ctrl Enter">
            {post.isPending && <Spinner />} Comment
          </Button>
        </div>
      </div>
    </form>
  )
}

/**
 * The pull request's conversation, as on its host: comments on it as a whole, reviews sent, what was done (commits,
 * Sprocket's reviews, CI) and the review threads, in order; a box to comment at once. Unresolved shows the threads
 * still open alone.
 */
export function Conversation({ id, pr, runs }: { id: PrId; pr: PrDetail; runs: Run[] }) {
  const [filter, setFilter] = useState<ConvFilter>('all')
  const [quote, setQuote] = useState<Quote | null>(null)
  const list = entries(pr, runs, filter)
  const quoteIt = (q: Quote) => {
    setQuote(q)
    document.getElementById('conversation-comment')?.focus()
  }
  const item = (e: Entry) => {
    if (e.kind === 'event') return <EventLine who={e.who} text={e.text} at={e.at} tone={e.tone} />
    if (e.kind === 'note') {
      const n = e.note
      // A review with no text, and what was done: a line
      if (n.kind === 'event' || (n.kind === 'review' && !n.body.trim()))
        return <EventLine who={n.author} text={n.kind === 'review' ? verdictText(n.state) : n.body} at={n.createdAt} tone={noteTone(n)} url={n.url} />
      return <CommentCard note={n} pr={pr} onQuote={quoteIt} />
    }
    const t = e.thread
    return (
      <div
        className="rounded-[14px] bg-muted px-4 py-3"
        style={{ boxShadow: `inset 0 0 0 1px ${t.resolved ? 'var(--line)' : 'color-mix(in srgb, var(--t-w) 35%, transparent)'}` }}
      >
        <ThreadCard
          id={id}
          thread={t}
          canReply={pr.state === 'OPEN'}
          showCode
          onShowInFiles={() => showInDiff(t.path, t.line, t.side)}
          where={
            <>
              <button
                type="button"
                title="Show in Files"
                className="min-w-0 truncate font-mono text-xs text-foreground underline-offset-2 hover:underline"
                onClick={() => showInDiff(t.path, t.line, t.side)}
              >
                {t.path}
                {t.line ? `:${t.line}` : t.originalLine ? ` (was line ${t.originalLine})` : ''}
              </button>
              <span
                className="h-5 rounded-full px-2 text-[0.6875rem] leading-5 font-semibold"
                style={{
                  color: t.resolved ? 'var(--t-d)' : 'var(--t-w)',
                  background: `color-mix(in srgb, ${t.resolved ? 'var(--t-d)' : 'var(--t-w)'} 14%, transparent)`,
                }}
              >
                {t.resolved ? 'Resolved' : 'Unresolved'}
              </span>
            </>
          }
        />
      </div>
    )
  }
  return (
    <section aria-labelledby="conversation" className="mt-3 flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <h2 id="conversation" className="text-sm font-semibold">
          Conversation
        </h2>
        <span className="flex-1 text-xs text-muted-foreground">{convMeta(pr)}</span>
        <div role="group" aria-label="Show" className="flex gap-0.5 rounded-[12px] bg-muted p-[3px]">
          {(['all', 'unresolved'] as const).map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={cn(
                'h-7 rounded-[9px] px-3 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground',
                filter === f && 'bg-card text-foreground shadow-[0_1px_3px_rgba(0,0,0,0.18)]',
              )}
            >
              {f === 'all' ? 'All' : 'Unresolved'}
            </button>
          ))}
        </div>
      </div>
      {list.map((e) => (
        <div key={e.key}>{item(e)}</div>
      ))}
      {list.length === 0 && (
        <span className="p-2.5 text-[0.8125rem] text-muted-foreground">{filter === 'unresolved' ? 'No unresolved threads.' : 'Nothing said on it yet.'}</span>
      )}
      <Composer id={id} pr={pr} quote={quote} onQuote={setQuote} />
    </section>
  )
}
