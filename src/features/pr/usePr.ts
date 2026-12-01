// What the pull request pane and the explanation panel share: the pull request, its files, its latest review, and
// the two actions that need a checkout (starting a review, asking a question).
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { api, type PrDetail, type PrFile, type PrRef } from '@/lib/api'
import { parsePatch, type DiffRow } from '@/lib/diff'
import {
  isActive,
  useDismissed,
  useFindings,
  useGitHubSession,
  usePrDetail,
  usePrFiles,
  useRuns,
  useSprocketSession,
} from '@/lib/queries'

export function prRef(pr: PrDetail): PrRef {
  return { repo: pr.repo, number: pr.number, title: pr.title, headSha: pr.headSha, baseRef: pr.baseRef }
}

/** Each file's diff, read once */
export function useDiffs(files: PrFile[] | undefined): Map<string, DiffRow[]> {
  return useMemo(() => new Map((files ?? []).map((f) => [f.path, f.patch ? parsePatch(f.patch) : []])), [files])
}

export function usePr(repo: string, number: number) {
  const detail = usePrDetail(repo, number)
  const files = usePrFiles(repo, number)
  const sprocket = useSprocketSession()
  const connected = !!sprocket.data?.reachable
  const runs = useRuns(repo, number, connected)
  const latest = runs.data?.[0]
  const findings = useFindings(latest)
  const dismissed = useDismissed(repo, number)
  const diffs = useDiffs(files.data)
  return { detail, files, sprocket, connected, runs, latest, busy: isActive(latest), findings, dismissed, diffs }
}

/** Who you are on GitHub, as Sprocket shows who started or asked */
export function useLogin(): string {
  return useGitHubSession().data?.login ?? 'someone'
}

/** Makes or moves the checkout, then starts the review workflow on it */
export function useStartReview(pr: PrDetail | undefined, busy: boolean) {
  const queryClient = useQueryClient()
  const login = useLogin()
  return useMutation({
    mutationFn: async (workflow: string) => {
      if (!pr) throw new Error('The pull request is still loading')
      return api.startReview(workflow, prRef(pr), login, busy)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['runs', pr?.repo, pr?.number] }),
  })
}
