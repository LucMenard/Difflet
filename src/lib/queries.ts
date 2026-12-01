// The data the screens read, through TanStack Query: what to poll and how often.
import { useQuery } from '@tanstack/react-query'
import { api, type ListTab, type PrId, type Run } from './api'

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

export function useViewed(id: PrId) {
  return useQuery({ queryKey: ['viewed', ...prKey(id)], queryFn: () => api.viewedFiles(id) })
}

export function useDrafts(id: PrId) {
  return useQuery({ queryKey: ['drafts', id.connector, id.repo, id.number], queryFn: () => api.drafts(id) })
}

export function usePrList(tab: ListTab, enabled: boolean) {
  return useQuery({ queryKey: ['prs', tab], queryFn: () => api.prList(tab), enabled, refetchInterval: 2 * 60_000 })
}

/** A pull request's place in query keys */
export const prKey = (id: PrId) => [id.connector, id.repo, id.number] as const

export function usePrDetail(id: PrId) {
  return useQuery({ queryKey: ['pr', ...prKey(id)], queryFn: () => api.prDetail(id), refetchInterval: 60_000 })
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

/** A run that is still going: its review is polled every few seconds */
export function isActive(run: Run | undefined): boolean {
  return !!run && (run.state === 'running' || run.state === 'waiting')
}

export function useRuns(id: PrId, enabled: boolean) {
  return useQuery({
    queryKey: ['runs', ...prKey(id)],
    queryFn: () => api.runs(id),
    enabled,
    refetchInterval: (query) => (isActive(query.state.data?.[0]) ? 4000 : 60_000),
  })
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
