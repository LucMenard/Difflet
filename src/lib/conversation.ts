// The Conversation of a pull request: what was said on it as a whole, the reviews sent, what was done (commits, CI,
// Sprocket's reviews), and the review threads, in the order they happened.
import type { Note, PrDetail, Run, Thread } from './api.ts'

export type Entry =
  | { kind: 'note'; key: string; at: string; note: Note }
  | { kind: 'thread'; key: string; at: string; thread: Thread }
  /** Something LeafDiff knows of without the host: Sprocket's reviews, the head commit's checks */
  | { kind: 'event'; key: string; at: string | null; who: string; text: string; tone: string }

export type ConvFilter = 'all' | 'unresolved'

/** Two letters for a login: its first letters and digits */
export function initials(login: string | null | undefined): string {
  const letters = (login ?? '').replace(/\[bot\]$/, '').replace(/[^\p{L}\p{N}]/gu, '')
  return letters.slice(0, 2).toUpperCase() || '?'
}

/** A quote of what someone wrote, in Markdown, ahead of the answer */
export function quoted(who: string | null, text: string): string {
  const lines = text.trim().split('\n').map((l) => (l ? `> ${l}` : '>'))
  return [`> **${who ?? 'someone'}** wrote:`, '>', ...lines].join('\n')
}

/** What you post: the quote, if any, then what you wrote */
export function withQuote(quote: { who: string | null; text: string } | null, body: string): string {
  return quote ? `${quoted(quote.who, quote.text)}\n\n${body.trim()}` : body.trim()
}

/** How a person or app stands on the pull request, as the badge by their name says */
export function badgeOf(author: string | null, bot: boolean, pr: Pick<PrDetail, 'author' | 'reviewers'>): 'Agent' | 'Author' | 'Reviewer' | null {
  if (bot) return 'Agent'
  if (author && author === pr.author) return 'Author'
  if (author && pr.reviewers.some((r) => r.name === author)) return 'Reviewer'
  return null
}

/** A review's verdict as an event says it */
export function verdictText(state: string | null): string {
  switch (state) {
    case 'APPROVED':
      return 'approved these changes'
    case 'CHANGES_REQUESTED':
      return 'requested changes'
    case 'DISMISSED':
      return 'reviewed (dismissed)'
    default:
      return 'reviewed'
  }
}

/** The tone of an event's dot */
export function noteTone(note: Note): string {
  if (note.state === 'APPROVED' || /^(approved|merged)\b/.test(note.body)) return 'var(--t-d)'
  if (note.state === 'CHANGES_REQUESTED' || /^closed\b/.test(note.body)) return 'var(--t-f)'
  return 'var(--seg)'
}

const CHECKS: Record<string, [string, string]> = {
  SUCCESS: ['passed on the head commit', 'var(--t-d)'],
  FAILURE: ['failed on the head commit', 'var(--t-f)'],
  ERROR: ['failed on the head commit', 'var(--t-f)'],
  PENDING: ['is running on the head commit', 'var(--t-r)'],
  EXPECTED: ['waits for a check on the head commit', 'var(--t-w)'],
}

/** Sprocket's reviews of this pull request, as events: started, and finished with what it found */
function sprocketEvents(runs: Run[]): Entry[] {
  const out: Entry[] = []
  for (const run of runs) {
    // A fix is a run too: what it changed shows in Files, not here
    if (run.request) continue
    out.push({ kind: 'event', key: `run:${run.id}`, at: run.startedAt, who: 'Sprocket', text: `started a review (${run.workflowName})`, tone: 'var(--t-r)' })
    if (run.endedAt) {
      const ok = run.state === 'passed'
      const found = run.findingCount === 1 ? '1 finding' : `${run.findingCount} findings`
      out.push({
        kind: 'event',
        key: `run-end:${run.id}`,
        at: run.endedAt,
        who: 'Sprocket',
        text: ok ? `finished its review with ${found}` : `stopped its review (${run.state})`,
        tone: ok ? (run.findingCount ? 'var(--t-w)' : 'var(--t-d)') : 'var(--t-f)',
      })
    }
  }
  return out
}

/**
 * Everything in one list, oldest first: a thread at its first comment. The head commit's checks come last, as they
 * stand now; with the unresolved filter, the unresolved threads alone.
 */
export function entries(pr: PrDetail, runs: Run[], filter: ConvFilter): Entry[] {
  if (filter === 'unresolved') {
    return pr.threads.filter((t) => !t.resolved).map((t) => ({ kind: 'thread', key: `thread:${t.id}`, at: t.comments[0]?.createdAt ?? '', thread: t }))
  }
  const dated: Entry[] = [
    ...pr.conversation.map((note): Entry => ({ kind: 'note', key: `note:${note.id}`, at: note.createdAt, note })),
    ...pr.threads.map((thread): Entry => ({ kind: 'thread', key: `thread:${thread.id}`, at: thread.comments[0]?.createdAt ?? '', thread })),
    ...sprocketEvents(runs),
  ]
  // By time; the host's order where two are at the same time (a stable sort)
  dated.sort((a, b) => (Date.parse(a.at ?? '') || 0) - (Date.parse(b.at ?? '') || 0))
  const checks = pr.checks ? CHECKS[pr.checks] : undefined
  if (checks) dated.push({ kind: 'event', key: 'checks', at: null, who: 'CI', text: checks[0], tone: checks[1] })
  return dated
}

/** "3 comments · 2 threads on the code · 1 unresolved" */
export function convMeta(pr: PrDetail): string {
  const comments = pr.conversation.filter((n) => n.kind === 'comment' || (n.kind === 'review' && n.body.trim())).length
  const open = pr.threads.filter((t) => !t.resolved).length
  const parts = [comments === 1 ? '1 comment' : `${comments} comments`, pr.threads.length === 1 ? '1 thread on the code' : `${pr.threads.length} threads on the code`]
  if (open) parts.push(`${open} unresolved`)
  return parts.join(' · ')
}
