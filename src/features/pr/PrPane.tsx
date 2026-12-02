import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, ExternalLink, MessageCircleQuestion, RefreshCw } from 'lucide-react'
import { Markdown } from '@/components/Markdown'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { messageOf, type PrDetail, type PrFile, type PrId } from '@/lib/api'
import { CHECKS } from '@/lib/checks'
import { ago } from '@/lib/dates'
import { useLayout } from '@/lib/layout'
import { prKey } from '@/lib/queries'
import { openLink } from '@/lib/links'
import { useApp, type PrTab } from '@/lib/store'
import { cn } from '@/lib/utils'
import { AgentReview } from './AgentReview'
import { FilesTab } from './FilesTab'
import { FixSection } from './Fix'
import { FixContext } from './fixOffer'
import { ReviewButton } from './ReviewButton'
import { Threads } from './Threads'
import { YourReview } from './YourReview'
import { useFixOfferFor, usePr } from './usePr'

const REVIEW_STATES: Record<string, string> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'asked for changes',
  COMMENTED: 'commented',
  REQUESTED: 'asked',
  DISMISSED: 'dismissed',
}

function Fields({ pr, files }: { pr: PrDetail; files: PrFile[] | undefined }) {
  const checks = pr.checks ? CHECKS[pr.checks] : null
  // GitLab doesn't count lines on the merge request: the files do
  const counted = files && pr.additions === 0 && pr.deletions === 0
  const additions = counted ? files.reduce((n, f) => n + f.additions, 0) : pr.additions
  const deletions = counted ? files.reduce((n, f) => n + f.deletions, 0) : pr.deletions
  const changedFiles = files?.length ?? pr.changedFiles
  const fields: [string, React.ReactNode][] = [
    ['Author', pr.author ?? 'unknown'],
    ['Checks', checks ? <span key="checks" style={{ color: checks.color }}>{checks.label}</span> : <span key="checks" className="text-muted-foreground">None</span>],
    [
      'Size',
      <span key="size">
        {changedFiles} files <span className="text-[var(--add-fg)]">+{additions}</span>{' '}
        <span className="text-[var(--del-fg)]">−{deletions}</span>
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

/** The pull request's description, as its author wrote it. It folds, and stays folded for the next pull requests. */
function Description({ pr }: { pr: PrDetail }) {
  const open = useLayout((s) => s.description)
  const toggle = useLayout((s) => s.toggleDescription)
  return (
    <section aria-labelledby="description" className="overflow-hidden rounded-lg border">
      <h2 id="description" className={cn('bg-muted/40', open && 'border-b')}>
        <button type="button" aria-expanded={open} aria-controls="description-text" onClick={toggle} className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent/60">
          {open ? <ChevronDown className="size-4 text-muted-foreground" aria-hidden /> : <ChevronRight className="size-4 text-muted-foreground" aria-hidden />}
          <span className="text-sm font-semibold">Description</span>
          {pr.author && <span className="text-xs font-normal text-muted-foreground">· by {pr.author}</span>}
        </button>
      </h2>
      {open && (
        <div id="description-text">
          {/* The author's text: shown as sanitized Markdown, without its images */}
          {pr.body.trim() ? <Markdown text={pr.body} className="px-4 py-3" /> : <p className="px-4 py-3 text-sm text-muted-foreground">No description.</p>}
        </div>
      )}
    </section>
  )
}

/** The pull request picked. Its cards (a finding, a thread, in either tab) read from here whether Fix is offered. */
export function PrPane({ id }: { id: PrId }) {
  const state = usePr(id)
  const fixOffer = useFixOfferFor(state, state.detail.data)
  return (
    <FixContext.Provider value={fixOffer}>
      <Pane id={id} state={state} />
    </FixContext.Provider>
  )
}

function Pane({ id, state }: { id: PrId; state: ReturnType<typeof usePr> }) {
  const { detail } = state
  const queryClient = useQueryClient()
  const explain = useApp((s) => s.explain)
  const tab = useApp((s) => s.tab)
  const setTab = useApp((s) => s.setTab)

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
    for (const what of ['pr', 'files', 'runs', 'fix']) void queryClient.invalidateQueries({ queryKey: [what, ...prKey(id)] })
  }

  // What still waits on the Overview: open threads, and the agent's findings you haven't dismissed (with Sprocket)
  const gone = state.dismissed.data ?? {}
  const openFindings = state.connected ? (state.findings.data ?? []).filter((f) => !(String(f.id) in gone)).length : 0
  const openItems = openFindings + pr.threads.filter((t) => !t.resolved).length
  const tabs: { id: PrTab; label: string; badge: string | null }[] = [
    { id: 'overview', label: 'Overview', badge: openItems > 0 ? `${openItems} open` : null },
    { id: 'files', label: 'Files', badge: String(state.files.data?.length ?? pr.changedFiles) },
  ]

  // The Overview reads as a column; Files takes the width, for long lines and several panels
  const column = cn('mx-auto w-full px-6', tab === 'files' ? 'max-w-none' : 'max-w-[60rem]')

  return (
    // The header and Your review stay in place: only the tab between them scrolls
    <div className="flex h-full flex-col">
      <header className={cn(column, 'flex shrink-0 flex-col gap-3 pt-5')}>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="font-mono">
            {pr.repo}
            {pr.url.includes('/merge_requests/') ? '!' : '#'}
            {pr.number}
          </span>
          <span aria-hidden>·</span>
          <span className="truncate font-mono">{pr.headRef}</span>
          {pr.draft && <span className="rounded bg-muted px-1.5 py-0.5">Draft</span>}
          {pr.state !== 'OPEN' && <span className="rounded bg-muted px-1.5 py-0.5">{pr.state === 'MERGED' ? 'Merged' : 'Closed'}</span>}
          <div className="ml-auto flex items-center gap-1">
            {state.connected && (
              <>
                <ReviewButton state={state} />
                <Button variant="ghost" size="icon" title="Ask about the whole pull request" aria-label="Ask about the whole pull request" onClick={() => explain({ kind: 'pr' })}>
                  <MessageCircleQuestion className="size-4" />
                </Button>
              </>
            )}
            <Button variant="ghost" size="icon" title="Open in the browser" aria-label="Open in the browser" onClick={() => openLink(pr.url)}>
              <ExternalLink className="size-4" />
            </Button>
            <Button variant="ghost" size="icon" title="Refresh" aria-label="Refresh" onClick={refresh}>
              <RefreshCw className="size-4" />
            </Button>
          </div>
        </div>
        <h1 className="text-xl font-semibold">{pr.title}</h1>
        <div className="flex flex-wrap items-center gap-3 border-b">
          <div role="tablist" aria-label="Review sections" className="flex gap-1">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`panel-${t.id}`}
                onClick={() => setTab(t.id)}
                className={cn(
                  '-mb-px flex items-center gap-2 border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground hover:text-foreground',
                  tab === t.id && 'border-foreground text-foreground',
                )}
              >
                {t.label}
                {t.badge && <span className="rounded-full bg-muted px-1.5 py-0.5 text-[0.7rem] font-medium text-muted-foreground">{t.badge}</span>}
              </button>
            ))}
          </div>
          {tab === 'files' && pr.state === 'OPEN' && (
            <span className="ml-auto pb-1 text-xs text-muted-foreground">Click a line to comment · Shift+click to select a range</span>
          )}
        </div>
      </header>
      {/* A tab starts at its top (the key), and is a size container: the file list is as tall as what shows of it */}
      <div key={tab} className="min-h-0 flex-1 overflow-y-auto [container-type:size]">
        {tab === 'overview' ? (
          <div role="tabpanel" id="panel-overview" aria-labelledby="tab-overview" className={cn(column, 'flex flex-col gap-5 py-5')}>
            <Fields pr={pr} files={state.files.data} />
            {pr.warnings.length > 0 && (
              <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">The host didn't give everything: {pr.warnings.join('; ')}</p>
            )}
            <Description pr={pr} />
            {/* Without Sprocket, what it offers isn't there at all */}
            {state.connected && <FixSection state={state} pr={pr} />}
            {state.connected && <AgentReview state={state} pr={pr} />}
            <Threads id={id} pr={pr} />
          </div>
        ) : (
          <div role="tabpanel" id="panel-files" aria-labelledby="tab-files" className={cn(column, 'py-5')}>
            <FilesTab state={state} pr={pr} />
          </div>
        )}
      </div>
      <footer className="shrink-0 border-t">
        <div className={column}>
          <YourReview state={state} pr={pr} />
        </div>
      </footer>
    </div>
  )
}
