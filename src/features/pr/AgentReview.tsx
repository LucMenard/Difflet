import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Markdown } from '@/components/Markdown'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { api, messageOf, type Finding, type Job, type PrDetail, type Run, type Severity } from '@/lib/api'
import { oldLineOf, showsLine } from '@/lib/diff'
import { prKey, useDrafts } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { showInDiff, where } from './places'
import { useLogin, type usePr } from './usePr'

type PrState = ReturnType<typeof usePr>

const SEVERITY: Record<Severity, { label: string; color: string; rank: number }> = {
  high: { label: 'High', color: 'var(--sev-high)', rank: 0 },
  medium: { label: 'Medium', color: 'var(--sev-medium)', rank: 1 },
  low: { label: 'Low', color: 'var(--sev-low)', rank: 2 },
}

const RUN_STATES: Record<string, string> = {
  running: 'Reviewing',
  waiting: 'Needs you in Sprocket',
  passed: 'Done',
  failed: 'Review failed',
  cancelled: 'Stopped',
  interrupted: 'Interrupted',
}

const JOB_COLORS: Record<string, string> = {
  done: 'var(--ok)',
  running: 'var(--brand)',
  preparing: 'var(--brand)',
  queued: 'var(--muted-foreground)',
  waiting: 'var(--sev-medium)',
  failed: 'var(--sev-high)',
  interrupted: 'var(--sev-high)',
  stopped: 'var(--muted-foreground)',
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  const s = SEVERITY[severity]
  return (
    <span className="shrink-0 rounded px-1.5 py-0.5 text-[0.7rem] font-semibold uppercase" style={{ color: s.color, background: `color-mix(in oklab, ${s.color} 14%, transparent)` }}>
      {s.label}
    </span>
  )
}

/** Each step's latest attempt, in the order they started */
function steps(run: Run): Job[] {
  const latest = new Map<string, Job>()
  for (const job of run.jobs) if (!job.superseded && job.kind !== 'ask') latest.set(`${job.scope}${job.stepId}`, job)
  return [...latest.values()]
}

/** What the last step wrote, once the run is done: the summary at the top */
function summaryOf(run: Run): string | null {
  if (run.state !== 'passed') return null
  const agents = steps(run).filter((j) => j.kind === 'agent' && j.state === 'done' && j.output)
  return agents[agents.length - 1]?.output ?? null
}

function FindingCard({
  finding,
  outdated,
  dismissedReason,
  onExplain,
  onPost,
  drafted,
  onDismiss,
  onRestore,
  onShow,
}: {
  finding: Finding
  outdated: boolean
  dismissedReason?: string | null
  onExplain: () => void
  onPost: (withSuggestion: boolean) => void
  drafted: boolean
  onDismiss: (reason: string | null) => void
  onRestore: () => void
  onShow: (() => void) | null
}) {
  const [asking, setAsking] = useState(false)
  const [withSuggestion, setWithSuggestion] = useState(false)
  const [reason, setReason] = useState('')
  const dismissed = dismissedReason !== undefined
  return (
    <li className={cn('flex flex-col gap-1.5 border-b px-4 py-3 last:border-b-0', dismissed && 'opacity-60')}>
      <div className="flex items-start gap-2">
        <SeverityBadge severity={finding.severity} />
        <span className="min-w-0 flex-1 text-sm font-medium">{finding.title}</span>
        <div className="flex shrink-0 gap-1">
          <Button size="xs" variant="outline" onClick={onExplain}>
            Explain
          </Button>
          {!dismissed && (
            <Button
              size="xs"
              variant="outline"
              disabled={drafted || outdated}
              title={drafted ? 'In your review' : outdated ? 'Outdated: the line it was about changed' : 'Add it to your review as a comment'}
              onClick={() => onPost(withSuggestion)}
            >
              {drafted ? 'In your review' : 'Post'}
            </Button>
          )}
          {dismissed ? (
            <Button size="xs" variant="ghost" onClick={onRestore}>
              Restore
            </Button>
          ) : (
            <Button size="xs" variant="ghost" onClick={() => setAsking((a) => !a)}>
              Dismiss
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {onShow ? (
          <button type="button" className="font-mono underline-offset-2 hover:underline" onClick={onShow}>
            {where(finding)}
          </button>
        ) : (
          <span className="font-mono">{where(finding)}</span>
        )}
        {outdated && <span className="rounded bg-muted px-1.5">outdated</span>}
        <span>· {finding.foundBy.join(', ')}</span>
        {dismissed && <span>· dismissed{dismissedReason ? `: ${dismissedReason}` : ''}</span>}
      </div>
      {!dismissed && <Markdown text={finding.body} className="text-muted-foreground" />}
      {!dismissed && finding.suggestion && (
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            Suggested change (from the agent: check it before using it)
            <label className="ml-auto flex items-center gap-1.5">
              <input type="checkbox" checked={withSuggestion} onChange={(e) => setWithSuggestion(e.target.checked)} />
              Include it when posting
            </label>
          </span>
          <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs">{finding.suggestion}</pre>
        </div>
      )}
      {asking && (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            onDismiss(reason.trim() || null)
            setAsking(false)
            setReason('')
          }}
        >
          <input
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why? (optional, kept here)"
            aria-label="Why dismiss it"
            maxLength={280}
            className="h-7 min-w-0 flex-1 rounded-md border bg-background px-2 text-xs outline-none focus:border-ring"
          />
          <Button size="xs" type="submit">
            Dismiss
          </Button>
        </form>
      )}
    </li>
  )
}

export function AgentReview({ state, pr }: { state: PrState; pr: PrDetail }) {
  const { connected, runs, latest, findings, dismissed, diffs, busy } = state
  const explain = useApp((s) => s.explain)
  const queryClient = useQueryClient()
  const login = useLogin(pr.connector)
  const [showDismissed, setShowDismissed] = useState(false)

  const dismiss = useMutation({
    mutationFn: ({ id, reason, undo }: { id: number; reason: string | null; undo: boolean }) =>
      api.dismissFinding(state.id, String(id), reason, undo),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['dismissed', ...prKey(state.id)] }),
  })
  const drafts = useDrafts(state.id)
  const draftedFindings = new Set((drafts.data ?? []).map((d) => d.finding).filter((f): f is string => !!f))
  const post = useMutation({
    mutationFn: ({ finding, withSuggestion }: { finding: Finding; withSuggestion: boolean }) => {
      // A fence longer than any run of backticks in the suggestion, so it can't close the block early
      const fence = '`'.repeat(Math.max(3, ...[...(finding.suggestion ?? '').matchAll(/`+/g)].map((m) => m[0].length + 1)))
      const suggestion = withSuggestion && finding.suggestion ? `\n\nSuggested change:\n\n${fence}\n${finding.suggestion}\n${fence}` : ''
      const onLine = finding.file && finding.line
      const line = finding.endLine ?? finding.line
      const rows = finding.file ? diffs.get(finding.file) : undefined
      return api.draftAdd(state.id, {
        path: onLine ? finding.file : null,
        line: onLine ? line : null,
        oldLine: onLine && rows && line ? oldLineOf(rows, line) : null,
        oldPath: (finding.file && state.files.data?.find((x) => x.path === finding.file)?.previousPath) ?? null,
        body: `**${finding.title}**\n\n${finding.body}${suggestion}`,
        finding: String(finding.id),
      })
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['drafts', ...prKey(state.id)] }),
  })
  const stop = useMutation({
    mutationFn: (run: Run) => api.cancelRun(run.id, login),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['runs', ...prKey(state.id)] }),
  })

  let body
  if (!connected) {
    body = <p className="px-4 py-3 text-sm text-muted-foreground">Connect Sprocket in Settings to have its agents review this pull request.</p>
  } else if (runs.isPending) {
    body = <Spinner className="m-4 size-6" />
  } else if (runs.error) {
    body = <p className="px-4 py-3 text-sm text-muted-foreground">{messageOf(runs.error)}</p>
  } else if (!latest) {
    body = <p className="px-4 py-3 text-sm text-muted-foreground">No agent review yet. Start one with Review with Sprocket.</p>
  } else {
    const gone = dismissed.data ?? {}
    const all = [...(findings.data ?? [])].sort((a, b) => SEVERITY[a.severity].rank - SEVERITY[b.severity].rank)
    const shown = all.filter((f) => showDismissed || !(String(f.id) in gone))
    const hidden = all.length - all.filter((f) => !(String(f.id) in gone)).length
    const summary = summaryOf(latest)
    const reviewedSha = latest.pullRequest?.headSha
    const behind = reviewedSha && reviewedSha !== pr.headSha
    body = (
      <>
        <div className="flex flex-wrap items-center gap-1.5 px-4 py-3">
          {steps(latest).map((job) => (
            <span key={job.id} title={job.error ?? job.state} className="flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs">
              <span className={cn('size-2 rounded-full', job.state === 'running' && 'animate-pulse')} style={{ background: JOB_COLORS[job.state] ?? 'var(--muted-foreground)' }} />
              {job.stepId.replace(/_/g, ' ')}
            </span>
          ))}
        </div>
        {latest.approvals.length > 0 && (
          <p className="mx-4 mb-3 rounded-md border px-3 py-2 text-sm">
            Waiting for you in Sprocket: {latest.approvals[0].summary}{' '}
            <button type="button" className="text-[var(--action)] underline-offset-2 hover:underline" onClick={() => void api.showRun(latest.id)}>
              Open in Sprocket
            </button>
          </p>
        )}
        {behind && (
          <p className="mx-4 mb-3 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
            Reviewed at {reviewedSha.slice(0, 7)}: the pull request has new commits since.
          </p>
        )}
        {summary && <Markdown text={summary} className="px-4 pb-3" />}
        {findings.error && <p className="px-4 pb-3 text-sm text-muted-foreground">{messageOf(findings.error)}</p>}
        {shown.length > 0 ? (
          <ul className="border-t">
            {shown.map((f) => {
              const rows = f.file ? diffs.get(f.file) : undefined
              const outdated = !!(f.file && f.line && rows && !showsLine(rows, f.line)) || (!!f.headSha && f.headSha !== pr.headSha)
              return (
                <FindingCard
                  key={f.id}
                  finding={f}
                  outdated={outdated}
                  dismissedReason={String(f.id) in gone ? gone[String(f.id)] : undefined}
                  onExplain={() => explain({ kind: 'finding', finding: f })}
                  onPost={(withSuggestion) => post.mutate({ finding: f, withSuggestion })}
                  drafted={draftedFindings.has(String(f.id)) || (post.isPending && post.variables?.finding.id === f.id)}
                  onDismiss={(reason) => dismiss.mutate({ id: f.id, reason, undo: false })}
                  onRestore={() => dismiss.mutate({ id: f.id, reason: null, undo: true })}
                  onShow={f.file && rows ? () => showInDiff(f.file!, f.line) : null}
                />
              )
            })}
          </ul>
        ) : (
          latest.state === 'passed' && <p className="px-4 pb-3 text-sm text-muted-foreground">No findings.</p>
        )}
        {hidden > 0 && (
          <button type="button" className="border-t px-4 py-2 text-left text-xs text-muted-foreground hover:text-foreground" onClick={() => setShowDismissed((s) => !s)}>
            {showDismissed ? 'Hide' : 'Show'} {hidden} dismissed
          </button>
        )}
      </>
    )
  }

  return (
    <section aria-labelledby="agent-review" className="overflow-hidden rounded-lg border">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2">
        <h2 id="agent-review" className="text-sm font-semibold">
          Agent review
        </h2>
        {latest && (
          <span className="text-xs text-muted-foreground">
            · Sprocket run #{latest.number} · {RUN_STATES[latest.state] ?? latest.state}
            {latest.costUsd > 0 && ` · $${latest.costUsd.toFixed(2)}`}
          </span>
        )}
        {busy && <Spinner className="size-3.5" label="Reviewing" />}
        <div className="ml-auto flex gap-1">
          {latest && busy && (
            <Button size="xs" variant="ghost" disabled={stop.isPending} onClick={() => stop.mutate(latest)}>
              Stop
            </Button>
          )}
          {latest && (
            <Button size="xs" variant="ghost" onClick={() => void api.showRun(latest.id)}>
              Open in Sprocket
            </Button>
          )}
        </div>
      </div>
      {body}
    </section>
  )
}
