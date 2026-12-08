// Local statuses: where each pull request stands for you, worked out here and kept on this computer; the host is never
// told. No imports with `@/`: the tests run with Node alone.
import type { LocalFacts, PrSummary } from './api.ts'
import { checksOf, ciOf, prKeyOf, type Checks } from './listing.ts'

export type LocalStatus = 'waiting' | 'running' | 'decision' | 'publish' | 'done' | 'blocked'

/** In the board's order: from nothing started to done, then what is stuck */
export const LOCAL_STATUSES: LocalStatus[] = ['waiting', 'running', 'decision', 'publish', 'done', 'blocked']

export const STATUS_INFO: Record<LocalStatus, { label: string; tag: string; hint: string; tone: string }> = {
  waiting: { label: 'Waiting for my review', tag: 'To review', hint: 'nothing started', tone: 'var(--t-n)' },
  running: { label: 'Review running', tag: 'Running', hint: 'agents at work', tone: 'var(--t-r)' },
  decision: { label: 'Needs my decision', tag: 'Needs me', hint: 'findings or a request', tone: 'var(--t-w)' },
  publish: { label: 'Review to publish', tag: 'To publish', hint: 'drafted, not published', tone: 'var(--t-p)' },
  done: { label: 'Review done', tag: 'Done', hint: 'published at this commit', tone: 'var(--t-d)' },
  blocked: { label: 'Blocked', tag: 'Blocked', hint: 'CI or the review failed', tone: 'var(--t-f)' },
}

export const isLocalStatus = (s: unknown): s is LocalStatus => typeof s === 'string' && (LOCAL_STATUSES as string[]).includes(s)

/** The pull request's head commit, from the checks asked apart, else from the list itself */
export function headOf(pr: PrSummary, checks: Checks): string | null {
  return checks[prKeyOf(pr)]?.headSha ?? pr.headSha ?? null
}

/**
 * The status worked out from what is known, first match wins:
 * 1. an agent LeafDiff started asks you something: Needs my decision; one is at work: Review running
 * 2. comments drafted, not published: Review to publish
 * 3. the latest review LeafDiff started since you last published failed: Blocked; it found what you haven't
 *    dismissed: Needs my decision
 * 4. you published a review at the head commit (or the head isn't known): Review done. New commits since bring it
 *    back to waiting
 * 5. CI failing: Blocked
 * 6. otherwise: Waiting for my review
 */
export function autoStatus(facts: LocalFacts | undefined, head: string | null, ci: string | null): LocalStatus {
  if (facts?.active === 'waiting') return 'decision'
  if (facts?.active) return 'running'
  if (facts && facts.drafts > 0) return 'publish'
  const review = facts?.review
  if (review && (review.state === 'failed' || review.state === 'interrupted')) return 'blocked'
  if (review && review.findings > review.dismissed) return 'decision'
  if (facts?.publishedHead && (!head || head.toLowerCase() === facts.publishedHead.toLowerCase())) return 'done'
  if (ciOf(ci) === 'failing') return 'blocked'
  return 'waiting'
}

export interface StatusOf {
  status: LocalStatus
  /** What it would be without the one set by hand */
  auto: LocalStatus
  manual: boolean
}

export type Facts = Record<string, LocalFacts | undefined>

export function statusOf(pr: PrSummary, facts: Facts, checks: Checks): StatusOf {
  const known = facts[prKeyOf(pr)]
  const auto = autoStatus(known, headOf(pr, checks), checksOf(pr, checks))
  const manual = isLocalStatus(known?.manual) ? known.manual : null
  return { status: manual ?? auto, auto, manual: !!manual }
}

/** The board's columns: every status, each with its pull requests in the order given */
export function statusLanes(shown: PrSummary[], status: (pr: PrSummary) => LocalStatus): { id: LocalStatus; items: PrSummary[] }[] {
  return LOCAL_STATUSES.map((id) => ({ id, items: shown.filter((pr) => status(pr) === id) }))
}

/** The list's line under its title: what waits on you, then what runs */
export function statusSummary(shown: PrSummary[], status: (pr: PrSummary) => LocalStatus): string {
  const count = (s: LocalStatus) => shown.filter((pr) => status(pr) === s).length
  return [
    [count('decision'), 'need me'],
    [count('publish'), 'to publish'],
    [count('running'), 'running'],
  ]
    .filter(([n]) => (n as number) > 0)
    .map(([n, what]) => `${n} ${what}`)
    .join(' · ')
}

/** The tabs whose pull requests you review: the others (Mine, Done) keep where they stand on the host */
export const statusTab = (tab: string) => tab === 'review' || tab === 'all'
