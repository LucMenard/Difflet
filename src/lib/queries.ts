// The data the screens read, through TanStack Query: what to poll and how often.
import { keepPreviousData, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'
import { api, type Connector, type ListTab, type LocalFacts, type PrId, type PrStates, type PrSummary, type Run, type Workflow } from './api'
import { followedRepos, toCheck, type Checks } from './listing'

export function useConnectors() {
  return useQuery({ queryKey: ['connectors'], queryFn: api.connectors, staleTime: Infinity })
}

/** When Sprocket last answered, so one missed poll doesn't hide what it offers */
let sprocketSeenAt = 0
const SPROCKET_GRACE = 150_000

export function useSprocketSession() {
  return useQuery({
    queryKey: ['sprocket-session'],
    queryFn: async () => {
      const session = await api.sprocketSession()
      if (session?.reachable) sprocketSeenAt = Date.now()
      return session
    },
    refetchInterval: 60_000,
  })
}

/** Whether Sprocket answers: without it, what it offers (reviews, findings, explanations) isn't shown at all. It must
 * have stopped answering for a few minutes to count as gone, so a hiccup doesn't close an explanation being read. */
export function useSprocketReady(): boolean {
  const session = useSprocketSession()
  if (session.data?.reachable) return true
  if (session.data === null) return false
  return sprocketSeenAt > 0 && session.dataUpdatedAt - sprocketSeenAt < SPROCKET_GRACE
}

/** What agents on pull requests wait on you for, read every few seconds while Sprocket answers */
export function useApprovals() {
  const ready = useSprocketReady()
  return useQuery({ queryKey: ['approvals'], queryFn: api.approvals, enabled: ready, refetchInterval: 2_500, retry: false })
}

export function useViewed(id: PrId) {
  return useQuery({ queryKey: ['viewed', ...prKey(id)], queryFn: () => api.viewedFiles(id) })
}

export function useDrafts(id: PrId) {
  return useQuery({ queryKey: ['drafts', id.connector, id.repo, id.number], queryFn: () => api.drafts(id) })
}

/** A tab of the list. `all` lists the open pull requests of `repos`, and is read again when that set changes */
export function usePrList(tab: ListTab, enabled: boolean, repos?: Record<string, string[]>) {
  return useQuery({
    queryKey: tab === 'all' ? ['prs', tab, JSON.stringify(repos ?? {})] : ['prs', tab],
    queryFn: () => api.prList(tab, tab === 'all' ? repos : undefined),
    enabled,
    refetchInterval: 2 * 60_000,
    // While "All"'s set of repositories changes, its list stays instead of emptying. Never another tab's list
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === tab ? previous : undefined),
  })
}

/**
 * The repositories "All" lists: those linked in Settings, and those of the pull requests you review or wrote. Never
 * those "All" itself found: the set would feed itself. `partial`: a connector's To review or Mine couldn't be read, so
 * some of its repositories may be missing for now.
 */
export function useFollowedRepos(enabled: boolean) {
  const linked = useRepos()
  const review = usePrList('review', enabled)
  const mine = usePrList('mine', enabled)
  const repos = useMemo(() => {
    const seen = [review.data, mine.data].flatMap((parts) => (parts ?? []).flatMap((p) => p.items)).map((pr) => ({ connector: pr.connector, repo: pr.repo }))
    return followedRepos(
      (linked.data ?? []).map((r) => ({ connector: r.connector, repo: r.repo })),
      seen,
    )
  }, [linked.data, review.data, mine.data])
  const partial = !!review.error || !!mine.error || [review.data, mine.data].some((parts) => (parts ?? []).some((p) => p.error))
  // Known once the lists it is made from were read: before that "All" would be asked about a part of them
  return { repos, partial, ready: !review.isPending && !mine.isPending && !linked.isPending }
}

/** How soon the state is asked again while the host works out whether pull requests merge cleanly, and how often */
const SOON = 8_000
const SOON_TIMES = 2

/**
 * The state of the open pull requests listed (checks, reviews, conflicts), asked per connector apart from the list: a
 * host that doesn't answer leaves the rows without it, with `error` saying why. `more`: there were too many to ask
 * about them all, and only the most recently updated were. `waiting`: the connectors whose first answer isn't there
 * yet. `noReviews`: a host gave the checks only.
 */
export function useChecks(items: PrSummary[], connectors: Connector[]) {
  // GitLab's lists would say the pipeline themselves; only GitHub's are asked for
  const groups = useMemo(() => toCheck(items, (pr) => connectors.find((c) => c.id === pr.connector)?.kind === 'github'), [items, connectors])
  const results = useQueries({
    queries: groups.map(({ connector, prs }) => ({
      // By the set asked about, in a steady order: a list read again unchanged asks nothing new
      queryKey: ['checks', connector, prs.map((p) => `${p.repo}#${p.number}`).sort().join(' ')],
      queryFn: () => api.prChecks(connector, prs.map((p) => ({ repo: p.repo, number: p.number }))),
      staleTime: 60_000,
      // GitHub works out whether a pull request merges cleanly after it is first asked: asked again soon, a couple
      // of times, rather than two minutes later
      refetchInterval: (query: { state: { data?: PrStates; dataUpdateCount: number } }) =>
        query.state.dataUpdateCount <= SOON_TIMES && Object.values(query.state.data?.prs ?? {}).some((s) => s.mergeable === 'UNKNOWN') ? SOON : 2 * 60_000,
      retry: false,
      // While a changed set is asked about, what was known of the same connector stays on the rows
      placeholderData: (previous: PrStates | undefined) => previous,
    })),
  })
  const checks: Checks = {}
  results.forEach((result, i) => {
    for (const [key, state] of Object.entries(result.data?.prs ?? {})) checks[`${groups[i].connector}/${key}`] = state
  })
  return {
    checks,
    error: results.find((r) => r.error)?.error ?? null,
    pending: results.some((r) => r.isPending),
    waiting: groups.filter((_, i) => results[i].isPending).map((g) => g.connector),
    noReviews: results.some((r) => r.data && !r.data.reviews),
    more: groups.some((g) => g.more),
  }
}

/** A pull request's place in query keys */
export const prKey = (id: PrId) => [id.connector, id.repo, id.number] as const

export function usePrDetail(id: PrId) {
  return useQuery({ queryKey: ['pr', ...prKey(id)], queryFn: () => api.prDetail(id), refetchInterval: 60_000 })
}

/** Who can be asked for a review on the repository: asked when the picker opens */
export function useRepoPeople(connector: string, repo: string, enabled: boolean) {
  return useQuery({ queryKey: ['repo-people', connector, repo], queryFn: () => api.repoPeople(connector, repo), enabled, staleTime: 10 * 60_000, retry: false })
}

/** How far behind its target the pull request is: asked again when its head moves */
export function useBehind(id: PrId, headSha: string | undefined, enabled: boolean) {
  return useQuery({ queryKey: ['behind', ...prKey(id), headSha], queryFn: () => api.prBehind(id), enabled: enabled && !!headSha, refetchInterval: 120_000, retry: false })
}

export function usePrFiles(id: PrId) {
  return useQuery({ queryKey: ['files', ...prKey(id)], queryFn: () => api.prFiles(id), refetchInterval: 60_000 })
}

export function useSettings() {
  return useQuery({ queryKey: ['settings'], queryFn: api.settings, staleTime: Infinity })
}

export function useRepos() {
  return useQuery({ queryKey: ['repos'], queryFn: api.reposList, staleTime: Infinity })
}

export function useWorkflows(enabled: boolean) {
  return useQuery({ queryKey: ['workflows'], queryFn: api.workflows, enabled, staleTime: 5 * 60_000 })
}

/** The workflows that review a pull request: those Sprocket offers for one, but for the ones that run a request */
export function reviewWorkflows(list: Workflow[] | undefined): Workflow[] {
  return (list ?? []).filter((w) => !w.forRequests)
}

/** The workflows Fix can start: offered for pull requests, and running what they are asked */
export function fixWorkflows(list: Workflow[] | undefined): Workflow[] {
  return (list ?? []).filter((w) => w.forRequests)
}

/** A run that is still going: its review is polled every few seconds */
export function isActive(run: Run | undefined): boolean {
  return !!run && (run.state === 'running' || run.state === 'waiting')
}

export function useRuns(id: PrId, enabled: boolean) {
  return useQuery({
    queryKey: ['runs', ...prKey(id)],
    queryFn: () => api.runs(id),
    enabled,
    // Any of them going (a review, a fix): they aren't all the latest
    refetchInterval: (query) => (query.state.data?.some(isActive) ? 4000 : 60_000),
  })
}

/** The fix going on or waiting on the pull request, kept by LeafDiff */
export function useFix(id: PrId, enabled: boolean) {
  return useQuery({ queryKey: ['fix', ...prKey(id)], queryFn: () => api.fix(id), enabled })
}

/** What the fix changed in the checkout, read once its agent has ended (`stamp`: its run and how it ended) */
export function useFixChange(id: PrId, enabled: boolean, stamp: string) {
  return useQuery({ queryKey: ['fix-change', ...prKey(id), stamp], queryFn: () => api.fixChange(id), enabled, retry: false, staleTime: 0 })
}

/** The commit a change was pushed as: it doesn't change, so it is read once */
export function usePushedChange(id: PrId, sha: string, enabled: boolean) {
  return useQuery({ queryKey: ['fix-pushed', ...prKey(id), sha], queryFn: () => api.fixPushedChange(id, sha), enabled, retry: false, staleTime: Infinity })
}

/** A run's findings, read again when its count changes (lists of runs carry only the count) */
export function useFindings(run: Run | undefined) {
  return useQuery({
    queryKey: ['findings', run?.id, run?.findingCount],
    queryFn: () => api.findings(run!.id),
    enabled: !!run && run.findingCount > 0,
    // While a new count is read, the same run's findings stay; another run's never show
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === run?.id ? previous : undefined),
  })
}

export function useDismissed(id: PrId) {
  return useQuery({ queryKey: ['dismissed', ...prKey(id)], queryFn: () => api.dismissedFindings(id) })
}

export function useItemQuestions(id: PrId) {
  return useQuery({ queryKey: ['item-questions', ...prKey(id)], queryFn: () => api.itemQuestions(id) })
}

export function useQuestion(id: string | undefined) {
  return useQuery({
    queryKey: ['question', id],
    queryFn: () => api.question(id!),
    enabled: !!id,
    // Polled while the agent writes, and not when Sprocket stopped answering
    refetchInterval: (query) => (query.state.data?.state === 'running' && !query.state.error ? 1000 : false),
  })
}

/** What the local statuses are worked out from changes when these do: drafts, dismissed findings, runs */
const STATUS_SOURCES = new Set(['drafts', 'dismissed', 'runs'])

/**
 * While Sprocket answers, the runs LeafDiff started are asked after every half minute, whatever is on screen: a change
 * to push by itself is pushed once its agent is done. What was learnt refreshes the local statuses.
 */
export function useRunsRefresh() {
  const queryClient = useQueryClient()
  const sprocket = useSprocketReady()
  useQuery({
    queryKey: ['runs-refresh'],
    queryFn: async () => {
      const changed = await api.runsRefresh()
      if (changed) {
        void queryClient.invalidateQueries({ queryKey: ['local-statuses'] })
        void queryClient.invalidateQueries({ queryKey: ['fix'] })
      }
      return changed
    },
    enabled: sprocket,
    refetchInterval: 30_000,
    retry: false,
  })
}

/**
 * What LeafDiff knows of each pull request listed, for its local status (`localStatus.ts`), by `connector/repo#number`.
 * A miss keeps what was known.
 */
export function useLocalFacts(prs: Pick<PrSummary, 'connector' | 'repo' | 'number'>[], enabled: boolean): Record<string, LocalFacts> {
  const queryClient = useQueryClient()
  const asked = useMemo(() => prs.map((p) => ({ connector: p.connector, repo: p.repo, number: p.number })), [prs])
  const keys = useMemo(() => asked.map((p) => `${p.connector}/${p.repo}#${p.number}`).sort(), [asked])

  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success' || !STATUS_SOURCES.has(String(event.query.queryKey[0]))) return
      clearTimeout(timer)
      timer = setTimeout(() => void queryClient.invalidateQueries({ queryKey: ['local-statuses'] }), 300)
    })
    return () => {
      clearTimeout(timer)
      unsubscribe()
    }
  }, [enabled, queryClient])

  const facts = useQuery({
    queryKey: ['local-statuses', keys],
    queryFn: () => api.localStatuses(asked),
    enabled: enabled && asked.length > 0,
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  })
  return facts.data ?? NO_FACTS
}
const NO_FACTS: Record<string, LocalFacts> = {}
