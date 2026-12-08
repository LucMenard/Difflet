// What the pull request pane and the explanation panel share: the pull request, its files, its latest review, and
// starting a review.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { api, type PrDetail, type PrFile, type PrId, type PrRef } from '@/lib/api'
import { parsePatch, type DiffRow } from '@/lib/diff'
import {
  fixWorkflows,
  isActive,
  prKey,
  useConnectors,
  useDismissed,
  useFindings,
  useFix,
  usePrDetail,
  usePrFiles,
  useRuns,
  useSettings,
  useSprocketReady,
  useSprocketSession,
  useWorkflows,
} from '@/lib/queries'
import { keyOf } from '@/lib/drag'
import { useApp } from '@/lib/store'
import type { FixOffer } from './fixOffer'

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
  // The latest review: a fix is a run on the pull request too, told apart by what it was asked
  const latest = runs.data?.find((r) => !r.request)
  const findings = useFindings(latest)
  const dismissed = useDismissed(id)
  const diffs = useDiffs(files.data)
  const fix = useFix(id, connected)
  // `busy`: an agent works in the checkout, whatever for; `reviewing`: the latest review is still going
  const busy = (runs.data ?? []).some(isActive)
  return { id, detail, files, sprocket, connected, runs, latest, busy, reviewing: isActive(latest), findings, dismissed, diffs, fix }
}

/**
 * Whether Fix is offered on the pull request: Sprocket answers and offers a workflow that runs what is asked on a pull
 * request (the one chosen in Settings, or the first). With why it can't start now, if it can't.
 */
export function useFixOfferFor(state: ReturnType<typeof usePr>, pr: PrDetail | undefined): FixOffer | null {
  const workflows = useWorkflows(state.connected)
  const settings = useSettings()
  const { connected, busy } = state
  const fix = state.fix.data ?? null
  const reading = state.fix.isPending || state.runs.isPending
  // A start in flight from any card of this pull request
  const starting = useApp((s) => !!pr && s.fixStarting === keyOf(pr))
  const offered = fixWorkflows(workflows.data)
  const workflow = (offered.find((w) => w.id === settings.data?.fixWorkflow) ?? offered[0])?.id
  return useMemo(() => {
    if (!pr || !connected || !workflow) return null
    const off =
      pr.state !== 'OPEN'
        ? 'This pull request is closed'
        : pr.crossRepository
          ? "This pull request comes from a fork: LeafDiff can't push to its branch"
          : fix && !fix.pushedSha
            ? 'A fix is already going or waiting on this pull request'
            : starting
              ? 'A fix is starting on this pull request'
              : busy
              ? 'An agent is working on this pull request'
              : reading
                ? 'Still reading what goes on here'
                : undefined
    return { pr, workflow, off, fix }
  }, [pr, connected, workflow, fix, starting, busy, reading])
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
