import { useQueryClient } from '@tanstack/react-query'
import { ExternalLink, MessageCircleQuestion, RefreshCw } from 'lucide-react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { messageOf, type PrDetail } from '@/lib/api'
import { ago } from '@/lib/dates'
import { openLink } from '@/lib/links'
import { useApp } from '@/lib/store'
import { AgentReview } from './AgentReview'
import { FilesAndDiff } from './FilesAndDiff'
import { ReviewButton } from './ReviewButton'
import { Threads } from './Threads'
import { usePr } from './usePr'

const CHECKS: Record<string, { label: string; color: string }> = {
  SUCCESS: { label: 'Passing', color: 'var(--ok)' },
  FAILURE: { label: 'Failing', color: 'var(--sev-high)' },
  ERROR: { label: 'Failing', color: 'var(--sev-high)' },
  PENDING: { label: 'Running', color: 'var(--sev-medium)' },
  EXPECTED: { label: 'Waiting', color: 'var(--sev-medium)' },
}

const REVIEW_STATES: Record<string, string> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'asked for changes',
  COMMENTED: 'commented',
  REQUESTED: 'asked',
  DISMISSED: 'dismissed',
}

function Fields({ pr }: { pr: PrDetail }) {
  const checks = pr.checks ? CHECKS[pr.checks] : null
  const fields: [string, React.ReactNode][] = [
    ['Author', pr.author ?? 'unknown'],
    ['Checks', checks ? <span key="checks" style={{ color: checks.color }}>{checks.label}</span> : <span key="checks" className="text-muted-foreground">None</span>],
    [
      'Size',
      <span key="size">
        {pr.changedFiles} files <span className="text-[var(--add-fg)]">+{pr.additions}</span>{' '}
        <span className="text-[var(--del-fg)]">−{pr.deletions}</span>
      </span>,
    ],
    ['Into', <span key="into" className="font-mono text-xs">{pr.baseRef}</span>],
    ['Updated', ago(pr.updatedAt)],
    [
      'Reviewers',
      pr.reviewers.length ? pr.reviewers.map((r) => `${r.name} (${REVIEW_STATES[r.state] ?? r.state.toLowerCase()})`).join(', ') : 'None',
    ],
  ]
  return (
    <dl className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-x-6 gap-y-2">
      {fields.map(([label, value]) => (
        <div key={label} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="truncate text-sm">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function PrPane({ repo, number }: { repo: string; number: number }) {
  const state = usePr(repo, number)
  const { detail } = state
  const queryClient = useQueryClient()
  const explain = useApp((s) => s.explain)

  if (detail.isPending) return <Spinner className="m-auto mt-24 size-10" />
  if (detail.error)
    return (
      <div className="flex flex-col items-center gap-3 p-10 text-center text-sm text-muted-foreground">
        {messageOf(detail.error)}
        <Button variant="outline" onClick={() => void detail.refetch()}>
          Retry
        </Button>
      </div>
    )
  const pr = detail.data

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['pr', repo, number] })
    void queryClient.invalidateQueries({ queryKey: ['files', repo, number] })
    void queryClient.invalidateQueries({ queryKey: ['runs', repo, number] })
  }

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-5">
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="font-mono">
            {pr.repo}#{pr.number}
          </span>
          <span aria-hidden>·</span>
          <span className="truncate font-mono">{pr.headRef}</span>
          {pr.draft && <span className="rounded bg-muted px-1.5 py-0.5">Draft</span>}
          {pr.state !== 'OPEN' && <span className="rounded bg-muted px-1.5 py-0.5">{pr.state === 'MERGED' ? 'Merged' : 'Closed'}</span>}
          <div className="ml-auto flex items-center gap-1">
            <ReviewButton state={state} />
            <Button variant="ghost" size="icon" title="Ask about the whole pull request" aria-label="Ask about the whole pull request" onClick={() => explain({ kind: 'pr' })}>
              <MessageCircleQuestion className="size-4" />
            </Button>
            <Button variant="ghost" size="icon" title="Open on GitHub" aria-label="Open on GitHub" onClick={() => openLink(pr.url)}>
              <ExternalLink className="size-4" />
            </Button>
            <Button variant="ghost" size="icon" title="Refresh" aria-label="Refresh" onClick={refresh}>
              <RefreshCw className="size-4" />
            </Button>
          </div>
        </div>
        <h1 className="text-xl font-semibold">{pr.title}</h1>
        <Fields pr={pr} />
        {pr.warnings.length > 0 && (
          <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
            GitHub didn't give everything: {pr.warnings.join('; ')}
          </p>
        )}
      </header>
      <AgentReview state={state} pr={pr} />
      <Threads pr={pr} />
      <FilesAndDiff state={state} pr={pr} />
    </div>
  )
}
