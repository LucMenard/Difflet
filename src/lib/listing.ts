// Filtering and ordering the list of pull requests. No imports with `@/`: the tests run with Node alone.
import type { PrSummary } from './api.ts'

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
  hideDrafts: boolean
}

export const NO_FILTERS: Filters = { text: '', repos: [], labels: [], authors: [], ci: 'any', hideDrafts: false }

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

/** The checks of each pull request, by `prKeyOf`: what was asked apart, else what the list itself said */
export type Checks = Record<string, string | undefined>

export function checksOf(pr: PrSummary, checks: Checks): string | null {
  return checks[prKeyOf(pr)] ?? pr.checks ?? null
}

/** How many filters are set */
export function activeCount(f: Filters): number {
  return (f.text.trim() ? 1 : 0) + f.repos.length + f.labels.length + f.authors.length + (f.ci !== 'any' ? 1 : 0) + (f.hideDrafts ? 1 : 0)
}

export function filterList(items: PrSummary[], checks: Checks, f: Filters): PrSummary[] {
  const words = f.text.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return items.filter((pr) => {
    if (f.hideDrafts && pr.draft) return false
    if (f.repos.length && !f.repos.includes(repoKeyOf(pr))) return false
    if (f.authors.length && !f.authors.includes(pr.author ?? '')) return false
    if (f.labels.length && !f.labels.every((name) => pr.labels.some((l) => l.name === name))) return false
    if (f.ci !== 'any' && ciOf(checksOf(pr, checks)) !== f.ci) return false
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
