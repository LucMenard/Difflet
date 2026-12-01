// The data the screens read, through TanStack Query: what to poll and how often.
import { useQuery } from '@tanstack/react-query'
import { api, type ListTab, type Run } from './api'

export function useGitHubSession() {
  return useQuery({ queryKey: ['github-session'], queryFn: api.githubSession, staleTime: 5 * 60_000 })
}

export function useSprocketSession() {
  return useQuery({ queryKey: ['sprocket-session'], queryFn: api.sprocketSession, refetchInterval: 60_000 })
}

export function usePrList(tab: ListTab, enabled: boolean) {
  return useQuery({ queryKey: ['prs', tab], queryFn: () => api.prList(tab), enabled, refetchInterval: 2 * 60_000 })
}

export function usePrDetail(repo: string, number: number) {
  return useQuery({ queryKey: ['pr', repo, number], queryFn: () => api.prDetail(repo, number), refetchInterval: 60_000 })
}

export function usePrFiles(repo: string, number: number) {
  return useQuery({ queryKey: ['files', repo, number], queryFn: () => api.prFiles(repo, number), refetchInterval: 60_000 })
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

export function useRuns(repo: string, number: number, enabled: boolean) {
  return useQuery({
    queryKey: ['runs', repo, number],
    queryFn: () => api.runs(repo, number),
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

export function useDismissed(repo: string, number: number) {
  return useQuery({ queryKey: ['dismissed', repo, number], queryFn: () => api.dismissedFindings(repo, number) })
}

export function useItemQuestions(repo: string, number: number) {
  return useQuery({ queryKey: ['item-questions', repo, number], queryFn: () => api.itemQuestions(repo, number) })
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
