// What the pull request pane and the explanation panel share: the pull request, its files, its latest review, and
// starting a review.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { api, type PrDetail, type PrFile, type PrId, type PrRef } from '@/lib/api'
import { parsePatch, type DiffRow } from '@/lib/diff'
import {
  isActive,
  prKey,
  useConnectors,
  useDismissed,
  useFindings,
  usePrDetail,
  usePrFiles,
  useRuns,
  useSprocketReady,
  useSprocketSession,
} from '@/lib/queries'

export function prRef(pr: PrDetail): PrRef {
  return { connector: pr.connector, repo: pr.repo, number: pr.number, title: pr.title, headSha: pr.headSha, baseRef: pr.baseRef }
}

/** Each file's diff, read once */
export function useDiffs(files: PrFile[] | undefined): Map<string, DiffRow[]> {
  return useMemo(() => new Map((files ?? []).map((f) => [f.path, f.patch ? parsePatch(f.patch) : []])), [files])
}

export function usePr(id: PrId) {
  const detail = usePrDetail(id)
  const files = usePrFiles(id)
  const sprocket = useSprocketSession()
  const connected = useSprocketReady()
  const runs = useRuns(id, connected)
  const latest = runs.data?.[0]
  const findings = useFindings(latest)
  const dismissed = useDismissed(id)
  const diffs = useDiffs(files.data)
  return { id, detail, files, sprocket, connected, runs, latest, busy: isActive(latest), findings, dismissed, diffs }
}

/** Who you are on the pull request's host, as Sprocket shows who started or asked */
export function useLogin(connector: string): string {
  return useConnectors().data?.find((c) => c.id === connector)?.login ?? 'someone'
}

/** Makes or moves the checkout, then starts the review workflow on it */
export function useStartReview(pr: PrDetail | undefined, busy: boolean) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (workflow: string) => {
      if (!pr) throw new Error('The pull request is still loading')
      // Who starts it, once the connectors are read (not "someone" right after launch)
      const connectors = await queryClient.fetchQuery({ queryKey: ['connectors'], queryFn: api.connectors, staleTime: Infinity })
      const login = connectors.find((c) => c.id === pr.connector)?.login ?? 'someone'
      return api.startReview(workflow, prRef(pr), login, busy)
    },
    onSettled: () => pr && queryClient.invalidateQueries({ queryKey: ['runs', ...prKey(pr)] }),
  })
}
