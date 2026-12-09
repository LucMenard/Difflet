import { useMutation, useQueryClient } from '@tanstack/react-query'
import { GripVertical } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Markdown } from '@/components/Markdown'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { dragSource, useDragging } from '@/features/drag/source'
import { api, messageOf, type Finding, type PrDetail, type Run, type Severity } from '@/lib/api'
import { showsLine } from '@/lib/diff'
import type { DropTarget } from '@/lib/drag'
import { draftFromFinding } from '@/lib/drafting'
import { findingRequest } from '@/lib/fixing'
import { prKey, useDrafts } from '@/lib/queries'
import { JOB_COLORS, lastOutput, stepsOf } from '@/lib/runs'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { useAddDraft } from './drafts'
import { FixAsk } from './Fix'
import { useFixOffer } from './fixOffer'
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

export function SeverityBadge({ severity }: { severity: Severity }) {
  const s = SEVERITY[severity]
  return (
    <span className="shrink-0 rounded px-1.5 py-0.5 text-[0.7rem] font-semibold uppercase" style={{ color: s.color, background: `color-mix(in oklab, ${s.color} 14%, transparent)` }}>
      {s.label}
    </span>
  )
}

/** What the last step wrote, once the run is done: the summary at the top */
function summaryOf(run: Run): string | null {
  return run.state === 'passed' ? lastOutput(run) : null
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
  const key = `finding:${finding.id}`
  const dragging = useDragging(key)
  // Fix, where Sprocket offers it; the form opens first, as a fix costs money and changes the checkout
  const offer = useFixOffer()
  const [fixing, setFixing] = useState(false)
  const fixButton = useRef<HTMLButtonElement>(null)
  const beingFixed = offer?.fix?.item === key
  // Where it can be dropped: what the buttons of this card do, as they stand when the drag starts
  // Four at most: Show in the diff stays a button of the card
  const targets = (): DropTarget[] => [
    { id: 'explain', name: 'Explain it', help: 'Why it matters and how to fix it', tone: 'agents', icon: 'explain', sprocket: true, run: onExplain },
    ...(dismissed
      ? [{ id: 'restore', name: 'Restore', help: 'Show it among the findings again', tone: 'plain', icon: 'restore', run: onRestore } satisfies DropTarget]
      : [
          {
            id: 'post',
            name: 'Add to your review',
            help: withSuggestion ? 'As a comment with its suggested change, published with your review' : 'As a comment on its line, published with your review',
            tone: 'review',
            icon: 'post',
            off: drafted ? 'Already in your review' : outdated ? 'Outdated: the line it was about changed' : undefined,
            run: () => onPost(withSuggestion),
          } satisfies DropTarget,
        ]),
    ...(offer && !dismissed
      ? [
          {
            id: 'fix',
            name: 'Ask an agent to fix it',
            help: 'It changes the checkout: you read the change, then push it',
            tone: 'change',
            icon: 'fix',
            sprocket: true,
            off: offer.off,
            run: () => setFixing(true),
          } satisfies DropTarget,
        ]
      : []),
    ...(dismissed ? [] : [{ id: 'dismiss', name: 'Dismiss', help: 'Hide it here: you can restore it', tone: 'plain', icon: 'dismiss', run: () => onDismiss(null) } satisfies DropTarget]),
  ]
  return (
    <li className={cn('flex flex-col gap-1.5 border-b px-4 py-3 last:border-b-0', dismissed && 'opacity-60', dragging && 'opacity-45')}>
      <div className="flex items-start gap-2">
        {/* Only the grip drags, so the card's text can still be selected */}
        <span
          {...dragSource(
            () => ({ kind: 'item', key, title: `“${finding.title}”`, subtitle: `${SEVERITY[finding.severity].label} finding · ${where(finding)}`, targets: targets() }),
            finding.title,
            (grip) => grip.closest('li'),
          )}
          title="Drag to explain, add to your review or dismiss"
          aria-hidden
          className="-ml-2.5 flex h-5 shrink-0 cursor-grab items-center text-muted-foreground/50 hover:text-foreground active:cursor-grabbing"
        >
          <GripVertical className="size-3.5" />
        </span>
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
              {drafted ? 'In your review' : 'Add to review'}
            </Button>
          )}
          {offer && !dismissed && (
            <Button
              ref={fixButton}
              size="xs"
              variant="outline"
              aria-expanded={fixing}
              // Still clickable while a form is open, to close it
              disabled={!!offer.off && !fixing}
              title={offer.off ?? 'Ask an agent of Sprocket to fix it in the checkout'}
              onClick={() => setFixing((f) => !f)}
            >
              Fix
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
        {beingFixed && <span className="rounded bg-muted px-1.5">being fixed</span>}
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
      {fixing && offer && !dismissed && (
        <FixAsk
          offer={offer}
          item={key}
          title={finding.title}
          request={(note) => findingRequest(finding, note)}
          onDone={() => {
            setFixing(false)
            // The form goes: the focus returns to where it came from
            fixButton.current?.focus()
          }}
        />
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
            className="h-7 min-w-0 flex-1 rounded-[10px] border border-transparent bg-background px-2 text-xs outline-none focus:border-ring"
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
  const { connected, runs, latest, findings, dismissed, diffs, reviewing: busy } = state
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
  const addDraft = useAddDraft(state.id)
  const post = {
    mutate: ({ finding, withSuggestion }: { finding: Finding; withSuggestion: boolean }) =>
      addDraft.mutate(draftFromFinding(finding, finding.file ? diffs.get(finding.file) : undefined, state.files.data, withSuggestion)),
    isPending: addDraft.isPending,
    finding: addDraft.variables?.finding,
  }
  const stop = useMutation({
    mutationFn: (run: Run) => api.cancelRun(run.id, login),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['runs', ...prKey(state.id)] }),
  })

  let body: ReactNode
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
        {/* The run's steps as the V3 canvas lights its stages: a bar each, the running one with a light sweeping it */}
        <ol aria-label="Workflow steps" className="grid gap-1.5 px-4 py-3" style={{ gridTemplateColumns: `repeat(${Math.max(1, stepsOf(latest).length)}, minmax(0, 1fr))` }}>
          {stepsOf(latest).map((job) => {
            const going = job.state === 'running' || job.state === 'preparing'
            const color = JOB_COLORS[job.state] ?? 'var(--seg)'
            return (
              <li key={job.id} title={job.error ?? job.state} className="flex min-w-0 flex-col gap-1.5 text-xs">
                <span className={cn('h-1 rounded-full', going && 'run-seg')} style={{ backgroundColor: color }} aria-hidden />
                <span className={cn('truncate', going ? 'font-semibold' : job.state === 'done' ? 'text-foreground' : 'text-muted-foreground')} style={going ? { color } : undefined}>
                  {job.stepId.replace(/_/g, ' ')}
                  <span className="sr-only">: {job.state}</span>
                </span>
              </li>
            )
          })}
        </ol>
        {latest.approvals.length > 0 && (
          <p className="mx-4 mb-3 rounded-[12px] bg-card px-3 py-2 text-sm">
            Waiting for you in Sprocket: {latest.approvals[0].summary}{' '}
            <button type="button" className="text-[var(--action)] underline-offset-2 hover:underline" onClick={() => void api.showRun(latest.id)}>
              Open in Sprocket
            </button>
          </p>
        )}
        {behind && (
          <p className="mx-4 mb-3 rounded-[12px] bg-card px-3 py-2 text-xs text-muted-foreground">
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
                  drafted={draftedFindings.has(String(f.id)) || (post.isPending && post.finding === String(f.id))}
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
    <section aria-labelledby="agent-review" className={cn('overflow-hidden rounded-[14px] bg-muted', busy && 'run-edge')}>
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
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
