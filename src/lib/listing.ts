// Filtering and ordering the list of pull requests. No imports with `@/`: the tests run with Node alone.
import type { PrState, PrSummary } from './api.ts'
import type { LocalStatus } from './localStatus.ts'

/** What the checks (CI) of a pull request say, in four words */
export type Ci = 'passing' | 'failing' | 'running' | 'none'
export type CiFilter = 'any' | Ci

export type Order = 'updated' | 'updatedOldest' | 'created' | 'createdOldest' | 'repo' | 'author' | 'ci'

export const ORDERS: { id: Order; label: string }[] = [
  { id: 'updated', label: 'Recently updated' },
  { id: 'updatedOldest', label: 'Least recently updated' },
  { id: 'created', label: 'Newest' },
  { id: 'createdOldest', label: 'Oldest' },
  { id: 'repo', label: 'Repository' },
  { id: 'author', label: 'Author' },
  { id: 'ci', label: 'CI: failing first' },
]

export interface Filters {
  /** Words that must all be in the title, the reference, the author or a label */
  text: string
  /** `connector/repo` keys: any of them */
  repos: string[]
  /** Label names: all of them */
  labels: string[]
  /** Any of them */
  authors: string[]
  ci: CiFilter
  /** Where they stand (`standingOf`): any of them */
  standings: Standing[]
  /** Your local statuses (`localStatus.ts`): any of them, on the tabs that have them */
  statuses: LocalStatus[]
  hideDrafts: boolean
}

export const NO_FILTERS: Filters = { text: '', repos: [], labels: [], authors: [], ci: 'any', standings: [], statuses: [], hideDrafts: false }

/** `connector/owner/name#412`: a pull request among all connectors */
export function prKeyOf(pr: Pick<PrSummary, 'connector' | 'repo' | 'number'>): string {
  return `${pr.connector}/${pr.repo}#${pr.number}`
}

export function repoKeyOf(pr: Pick<PrSummary, 'connector' | 'repo'>): string {
  return `${pr.connector}/${pr.repo}`
}

/** A host's state of checks (`SUCCESS`, `FAILURE`, `PENDING`…) in four words */
export function ciOf(state: string | null | undefined): Ci {
  switch (state) {
    case 'SUCCESS':
      return 'passing'
    case 'FAILURE':
    case 'ERROR':
      return 'failing'
    case 'PENDING':
    case 'EXPECTED':
      return 'running'
    default:
      return 'none'
  }
}

/** What was asked of the host apart from the list (checks, reviews, conflicts), by `prKeyOf` */
export type Checks = Record<string, PrState | undefined>

/** The checks of a pull request: what was asked apart, else what the list itself said */
export function checksOf(pr: PrSummary, checks: Checks): string | null {
  return checks[prKeyOf(pr)]?.checks ?? pr.checks ?? null
}

/** How many filters are set */
export function activeCount(f: Filters): number {
  return (f.text.trim() ? 1 : 0) + f.repos.length + f.labels.length + f.authors.length + (f.ci !== 'any' ? 1 : 0) + f.standings.length + f.statuses.length + (f.hideDrafts ? 1 : 0)
}

/** `status`: each pull request's local status, where the tab has them; without, that filter doesn't apply */
export function filterList(items: PrSummary[], checks: Checks, f: Filters, status?: (pr: PrSummary) => LocalStatus): PrSummary[] {
  const words = f.text.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return items.filter((pr) => {
    if (f.hideDrafts && pr.draft) return false
    if (f.repos.length && !f.repos.includes(repoKeyOf(pr))) return false
    if (f.authors.length && !f.authors.includes(pr.author ?? '')) return false
    if (f.labels.length && !f.labels.every((name) => pr.labels.some((l) => l.name === name))) return false
    if (f.ci !== 'any' && ciOf(checksOf(pr, checks)) !== f.ci) return false
    if (f.standings.length && !f.standings.includes(standingOf(pr, checks))) return false
    if (status && f.statuses.length && !f.statuses.includes(status(pr))) return false
    if (words.length) {
      // Both ways of writing a number: `#412` on GitHub, `!12` on GitLab
      const text = `${pr.repo}#${pr.number} !${pr.number} ${pr.title} ${pr.author ?? ''} ${pr.labels.map((l) => l.name).join(' ')}`.toLowerCase()
      if (!words.every((w) => text.includes(w))) return false
    }
    return true
  })
}

const CI_RANK: Record<Ci, number> = { failing: 0, running: 1, passing: 2, none: 3 }

export function sortList(items: PrSummary[], order: Order, checks: Checks): PrSummary[] {
  // As dates, not as text: hosts don't all write them alike (milliseconds, offsets). One that can't be read counts as
  // the oldest.
  const time = (iso: string) => Date.parse(iso) || 0
  const recent = (a: PrSummary, b: PrSummary) => time(b.updatedAt) - time(a.updatedAt)
  const by: Record<Order, (a: PrSummary, b: PrSummary) => number> = {
    updated: recent,
    updatedOldest: (a, b) => time(a.updatedAt) - time(b.updatedAt),
    created: (a, b) => time(b.createdAt) - time(a.createdAt),
    createdOldest: (a, b) => time(a.createdAt) - time(b.createdAt),
    repo: (a, b) => a.repo.localeCompare(b.repo) || b.number - a.number,
    author: (a, b) => (a.author ?? '').localeCompare(b.author ?? '') || recent(a, b),
    ci: (a, b) => CI_RANK[ciOf(checksOf(a, checks))] - CI_RANK[ciOf(checksOf(b, checks))] || recent(a, b),
  }
  return [...items].sort(by[order])
}

export interface Facets {
  repos: { key: string; repo: string; count: number }[]
  labels: { name: string; color: string | null; count: number }[]
  authors: { name: string; count: number }[]
}

/** What the list can be filtered by, with how many pull requests each has, the most frequent first */
export function facets(items: PrSummary[]): Facets {
  const repos = new Map<string, { key: string; repo: string; count: number }>()
  const labels = new Map<string, { name: string; color: string | null; count: number }>()
  const authors = new Map<string, { name: string; count: number }>()
  for (const pr of items) {
    const rk = repoKeyOf(pr)
    repos.set(rk, { key: rk, repo: pr.repo, count: (repos.get(rk)?.count ?? 0) + 1 })
    for (const l of pr.labels) labels.set(l.name, { name: l.name, color: labels.get(l.name)?.color ?? l.color, count: (labels.get(l.name)?.count ?? 0) + 1 })
    if (pr.author) authors.set(pr.author, { name: pr.author, count: (authors.get(pr.author)?.count ?? 0) + 1 })
  }
  const frequent = <T extends { count: number }>(m: Map<string, T>, name: (t: T) => string) =>
    [...m.values()].sort((a, b) => b.count - a.count || name(a).localeCompare(name(b)))
  return { repos: frequent(repos, (r) => r.repo), labels: frequent(labels, (l) => l.name), authors: frequent(authors, (a) => a.name) }
}

/**
 * Where a pull request stands, in one word. An open one: a draft, in conflict with its base, with changes requested,
 * waiting for a review, approved, or ready to merge (approved, no conflict, and no checks failing or running).
 * `unknown`: open, and the host didn't say how its reviews stand; never shown as waiting. The others: how they ended.
 */
export type Standing = 'conflicts' | 'changes' | 'pending' | 'approved' | 'mergeable' | 'draft' | 'unknown' | 'merged' | 'closed'

/** In the order an overview lists them: what holds a pull request back first, what nothing is known of last */
export const STANDINGS: Standing[] = ['conflicts', 'changes', 'pending', 'approved', 'mergeable', 'draft', 'unknown', 'merged', 'closed']

export function standingOf(pr: PrSummary, checks: Checks): Standing {
  if (pr.state !== 'open') return pr.state
  if (pr.draft) return 'draft'
  const asked = checks[prKeyOf(pr)]
  if (pr.conflicts || asked?.mergeable === 'CONFLICTING') return 'conflicts'
  switch (asked?.review) {
    case 'CHANGES_REQUESTED':
      return 'changes'
    case 'APPROVED': {
      // Ready only when the host said it merges cleanly: while it works that out, approved is all that is known
      const ci = ciOf(checksOf(pr, checks))
      return asked.mergeable === 'MERGEABLE' && (ci === 'passing' || ci === 'none') ? 'mergeable' : 'approved'
    }
    case 'REVIEW_REQUIRED':
    case 'NONE':
      return 'pending'
    default:
      return 'unknown'
  }
}

/** How many pull requests stand where, in the overview's order; where none stands isn't listed */
export function standingCounts(items: PrSummary[], checks: Checks): { id: Standing; count: number }[] {
  const counts = new Map<Standing, number>()
  for (const pr of items) counts.set(standingOf(pr, checks), (counts.get(standingOf(pr, checks)) ?? 0) + 1)
  return STANDINGS.filter((id) => counts.has(id)).map((id) => ({ id, count: counts.get(id) ?? 0 }))
}

/** A repository's pull requests in the list, and what they add up to */
export interface RepoGroup {
  /** `repoKeyOf`: the same name on two connectors makes two groups */
  key: string
  connector: string
  repo: string
  /** In the order they were given */
  items: PrSummary[]
  /** How many the list holds for this repository before the filters */
  total: number
  /** How many stand where: each pull request is counted once */
  counts: Record<Standing, number>
  /** The checks of the open ones */
  ci: Record<Ci, number>
}

/**
 * The list, one group per repository. Groups come in the order their first pull request does, so the order chosen
 * still decides which repository is on top; `all` is the list before the filters, for each group's total.
 */
export function groupList(shown: PrSummary[], checks: Checks, all: PrSummary[] = shown): RepoGroup[] {
  const totals = new Map<string, number>()
  for (const pr of all) totals.set(repoKeyOf(pr), (totals.get(repoKeyOf(pr)) ?? 0) + 1)
  const groups = new Map<string, RepoGroup>()
  for (const pr of shown) {
    const key = repoKeyOf(pr)
    let group = groups.get(key)
    if (!group) {
      const counts = Object.fromEntries(STANDINGS.map((s) => [s, 0])) as Record<Standing, number>
      group = { key, connector: pr.connector, repo: pr.repo, items: [], total: 0, counts, ci: { failing: 0, running: 0, passing: 0, none: 0 } }
      groups.set(key, group)
    }
    group.items.push(pr)
    group.counts[standingOf(pr, checks)] += 1
    if (pr.state === 'open') group.ci[ciOf(checksOf(pr, checks))] += 1
  }
  for (const group of groups.values()) group.total = Math.max(totals.get(group.key) ?? 0, group.items.length)
  return [...groups.values()]
}

interface RepoOf {
  connector: string
  repo: string
}

/**
 * The repositories "All" lists, per connector: each once (whatever its case), in a steady order. The ones you linked
 * come first, then the ones seen in your lists: when there are too many, the linked ones are the ones kept.
 */
export function followedRepos(linked: RepoOf[], seen: RepoOf[]): Record<string, string[]> {
  const by: Record<string, string[]> = {}
  const sorted = (list: RepoOf[]) => [...list].sort((a, b) => a.repo.toLowerCase().localeCompare(b.repo.toLowerCase()))
  for (const { connector, repo } of [...sorted(linked), ...sorted(seen)]) {
    const list = (by[connector] ??= [])
    if (!list.some((r) => r.toLowerCase() === repo.toLowerCase())) list.push(repo)
  }
  return Object.fromEntries(Object.entries(by).sort(([a], [b]) => a.localeCompare(b)))
}

/** The most pull requests whose checks are asked for, per connector: the most recently updated ones */
export const MAX_CHECKED = 300

/** The pull requests whose checks to ask for, per connector: the open ones, the most recently updated first */
export function toCheck(items: PrSummary[], asked: (pr: PrSummary) => boolean): { connector: string; prs: PrSummary[]; more: boolean }[] {
  const by = new Map<string, PrSummary[]>()
  for (const pr of items) {
    if (pr.state !== 'open' || !asked(pr)) continue
    let list = by.get(pr.connector)
    if (!list) by.set(pr.connector, (list = []))
    list.push(pr)
  }
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([connector, prs]) => {
      const recent = [...prs].sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))
      return { connector, prs: recent.slice(0, MAX_CHECKED), more: recent.length > MAX_CHECKED }
    })
}

/**
 * The board's columns (V3), when no pull request is open. The canvas sorts by what Sprocket's agents are doing (to
 * review, agents reviewing, needs your decision, blocked), which nothing lists across pull requests yet; these come
 * from what the host says instead: where a pull request stands, and its CI.
 */
export type Lane = 'review' | 'changes' | 'approved' | 'blocked' | 'closed'

export const LANES: { id: Lane; label: string; help: string }[] = [
  // Not "To review" as on the canvas: it holds drafts, and pull requests whose review state the host didn't give
  { id: 'review', label: 'Open', help: 'Waiting for a review, drafts, and those whose review state is not known' },
  { id: 'changes', label: 'Changes requested', help: 'A reviewer asked for changes' },
  { id: 'approved', label: 'Approved', help: 'Approved, ready to merge or not yet' },
  { id: 'blocked', label: 'Blocked', help: 'In conflict with their base, or CI failing' },
  { id: 'closed', label: 'Closed', help: 'Merged or closed' },
]

/** A pull request's column: what holds it back first (conflicts, failing CI), then where its reviews stand */
export function laneOf(pr: PrSummary, checks: Checks): Lane {
  const standing = standingOf(pr, checks)
  if (standing === 'merged' || standing === 'closed') return 'closed'
  if (standing === 'conflicts' || ciOf(checksOf(pr, checks)) === 'failing') return 'blocked'
  if (standing === 'changes') return 'changes'
  if (standing === 'approved' || standing === 'mergeable') return 'approved'
  return 'review'
}

/**
 * The board: each column with its pull requests, in the order given. The four open columns are always there (an
 * empty one says so); Closed only when it holds some. A list of closed ones only (Done) is one column.
 */
export function laneList(shown: PrSummary[], checks: Checks): { id: Lane; label: string; help: string; items: PrSummary[] }[] {
  const lanes = LANES.map((l) => ({ ...l, items: shown.filter((pr) => laneOf(pr, checks) === l.id) }))
  const open = shown.some((pr) => pr.state === 'open')
  return lanes.filter((l) => (l.id === 'closed' ? l.items.length > 0 : open || shown.length === 0))
}
