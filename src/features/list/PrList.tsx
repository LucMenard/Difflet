import { ChevronDown, GitMerge, GitPullRequest, GitPullRequestDraft, ListFilter, Search, Settings, X } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { dragSource, useDragging } from '@/features/drag/source'
import { messageOf, type Connector, type Label, type ListTab, type PrSummary } from '@/lib/api'
import { CHECKS } from '@/lib/checks'
import { keyOf } from '@/lib/drag'
import { ago } from '@/lib/dates'
import { useListPrefs } from '@/lib/listPrefs'
import { activeCount, checksOf, facets, filterList, ORDERS, prKeyOf, sortList, type CiFilter, type Filters, type Order } from '@/lib/listing'
import { useChecks, useConnectors, useFollowedRepos, usePrList, useSprocketSession } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'

const TABS: { id: ListTab; label: string; title: string }[] = [
  { id: 'review', label: 'To review', title: 'Open pull requests where a review is asked of you' },
  { id: 'mine', label: 'Mine', title: 'Your open pull requests' },
  { id: 'all', label: 'All', title: 'Every open pull request of the repositories you follow' },
  { id: 'done', label: 'Done', title: 'Closed pull requests you reviewed' },
]

const CI_FILTERS: { id: CiFilter; label: string }[] = [
  { id: 'any', label: 'Any' },
  { id: 'failing', label: 'Failing' },
  { id: 'running', label: 'Running' },
  { id: 'passing', label: 'Passing' },
  { id: 'none', label: 'None' },
]

/** Labels shown on a row before "+n" */
const ROW_LABELS = 3

function PrIcon({ pr }: { pr: PrSummary }) {
  if (pr.state === 'merged') return <GitMerge aria-label="Merged" className="size-3.5 text-[oklch(55.8%_0.288_302.321)]" />
  if (pr.draft) return <GitPullRequestDraft aria-label="Draft" className="size-3.5 text-muted-foreground" />
  if (pr.state === 'closed') return <GitPullRequest aria-label="Closed" className="size-3.5 text-[var(--sev-high)]" />
  return <GitPullRequest aria-label="Open" className="size-3.5 text-[var(--ok)]" />
}

/** `#412` on GitHub, `!12` on GitLab, as each host writes them */
export function numberMark(url: string, number: number): string {
  return `${url.includes('/merge_requests/') ? '!' : '#'}${number}`
}

/** A label: its name on a plain chip, its colour as a dot (it reads in both themes whatever the colour) */
function LabelChip({ label }: { label: Label }) {
  // The colour goes in a style: six hexadecimal digits, as the Rust side checked, or nothing
  const color = label.color && /^#[0-9a-f]{6}$/i.test(label.color) ? label.color : null
  return (
    <span className="inline-flex max-w-32 items-center gap-1 rounded-full border px-1.5 py-px text-[0.7rem] leading-4 text-muted-foreground" title={label.name}>
      <span className="size-2 shrink-0 rounded-full border border-foreground/10" style={color ? { background: color } : undefined} aria-hidden />
      <span className="truncate">{label.name}</span>
    </span>
  )
}

/** The checks of a pull request, as the canvas words them: "CI passed", "CI running", "CI failed" */
function CiChip({ state }: { state: string | null }) {
  const ci = state ? CHECKS[state] : null
  if (!ci) return null
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-px text-[0.7rem] leading-4 font-medium" style={{ color: ci.color, background: `color-mix(in oklab, ${ci.color} 14%, transparent)` }}>
      <span className={cn('size-1.5 rounded-full bg-current', (state === 'PENDING' || state === 'EXPECTED') && 'animate-pulse')} aria-hidden />
      {ci.ci}
    </span>
  )
}

function Row({ pr, checks, connector, current, onPick }: { pr: PrSummary; checks: string | null; connector: Connector | undefined; current: boolean; onPick: () => void }) {
  const dragging = useDragging(`pr:${keyOf(pr)}`)
  return (
    // The row drags as a whole: its link is what another app would get
    <li {...dragSource(() => ({ kind: 'pr', pr }), pr.url)} className={cn(dragging && 'opacity-45')}>
      <button
        type="button"
        onClick={onPick}
        aria-current={current ? 'true' : undefined}
        className={cn('flex w-full flex-col gap-1 border-b px-3.5 py-2.5 text-left transition-colors hover:bg-accent/60', current && 'bg-accent')}
      >
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <PrIcon pr={pr} />
          <span className="truncate font-mono">
            {pr.repo}
            {numberMark(pr.url, pr.number)}
          </span>
          <span className="ml-auto shrink-0">{ago(pr.updatedAt)}</span>
        </span>
        <span className="line-clamp-2 text-sm font-medium">{pr.title}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <CiChip state={checks} />
          <span className="truncate">{pr.author ?? 'unknown'}</span>
          {connector && <span className="truncate">· {connector.name}</span>}
        </span>
        {pr.labels.length > 0 && (
          <span className="flex flex-wrap items-center gap-1">
            {pr.labels.slice(0, ROW_LABELS).map((l) => (
              <LabelChip key={l.name} label={l} />
            ))}
            {pr.labels.length > ROW_LABELS && (
              <span className="text-[0.7rem] text-muted-foreground" title={pr.labels.slice(ROW_LABELS).map((l) => l.name).join(', ')}>
                +{pr.labels.length - ROW_LABELS}
              </span>
            )}
          </span>
        )}
      </button>
    </li>
  )
}

/** A choice you turn on or off in the filter panel */
function Toggle({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: ReactNode; title?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title}
      onClick={onClick}
      className={cn(
        'inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent/60',
        on && 'border-foreground/40 bg-accent text-foreground',
      )}
    >
      {children}
    </button>
  )
}

const toggled = (list: string[], value: string) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value])

/** The filters: what the list holds decides what can be chosen; what you chose stays listed even when it holds none */
function FilterPanel({ items, filters, set }: { items: PrSummary[]; filters: Filters; set: (patch: Partial<Filters>) => void }) {
  const f = useMemo(() => facets(items), [items])
  // A choice kept from before, that the list no longer has: shown, so it can be turned off
  const repos = [...f.repos, ...filters.repos.filter((key) => !f.repos.some((r) => r.key === key)).map((key) => ({ key, repo: key.slice(key.indexOf('/') + 1), count: 0 }))]
  const labels = [...f.labels, ...filters.labels.filter((name) => !f.labels.some((l) => l.name === name)).map((name) => ({ name, color: null, count: 0 }))]
  const authors = [...f.authors, ...filters.authors.filter((name) => !f.authors.some((a) => a.name === name)).map((name) => ({ name, count: 0 }))]
  const group = 'flex flex-col gap-1'
  const heading = 'text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase'
  return (
    <div id="list-filters" className="flex max-h-[50vh] flex-col gap-2.5 overflow-y-auto border-b bg-muted/30 p-3">
      <input
        value={filters.text}
        onChange={(e) => set({ text: e.target.value })}
        placeholder="Title, number, author, label…"
        aria-label="Filter by text"
        className="h-7 rounded-md border bg-background px-2 text-xs outline-none placeholder:text-muted-foreground focus:border-ring"
      />
      <div className={group}>
        <span className={heading} id="filter-ci">
          CI
        </span>
        <div role="group" aria-labelledby="filter-ci" className="flex flex-wrap gap-1">
          {CI_FILTERS.map((c) => (
            <Toggle key={c.id} on={filters.ci === c.id} onClick={() => set({ ci: c.id })}>
              {c.label}
            </Toggle>
          ))}
        </div>
      </div>
      {repos.length > 1 || filters.repos.length > 0 ? (
        <div className={group}>
          <span className={heading}>Repository</span>
          <div className="flex flex-wrap gap-1">
            {repos.map((r) => (
              <Toggle key={r.key} on={filters.repos.includes(r.key)} onClick={() => set({ repos: toggled(filters.repos, r.key) })} title={r.repo}>
                <span className="truncate font-mono">{r.repo}</span>
                <span className="opacity-60">{r.count}</span>
              </Toggle>
            ))}
          </div>
        </div>
      ) : null}
      {labels.length > 0 && (
        <div className={group}>
          <span className={heading}>Label</span>
          <div className="flex flex-wrap gap-1">
            {labels.map((l) => (
              <Toggle key={l.name} on={filters.labels.includes(l.name)} onClick={() => set({ labels: toggled(filters.labels, l.name) })} title={l.name}>
                <span
                  className="size-2 shrink-0 rounded-full border border-foreground/10"
                  style={l.color && /^#[0-9a-f]{6}$/i.test(l.color) ? { background: l.color } : undefined}
                  aria-hidden
                />
                <span className="truncate">{l.name}</span>
                <span className="opacity-60">{l.count}</span>
              </Toggle>
            ))}
          </div>
        </div>
      )}
      {authors.length > 1 || filters.authors.length > 0 ? (
        <div className={group}>
          <span className={heading}>Author</span>
          <div className="flex flex-wrap gap-1">
            {authors.map((a) => (
              <Toggle key={a.name} on={filters.authors.includes(a.name)} onClick={() => set({ authors: toggled(filters.authors, a.name) })}>
                <span className="truncate">{a.name}</span>
                <span className="opacity-60">{a.count}</span>
              </Toggle>
            ))}
          </div>
        </div>
      ) : null}
      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <input type="checkbox" checked={filters.hideDrafts} onChange={(e) => set({ hideDrafts: e.target.checked })} />
        Hide drafts
      </label>
    </div>
  )
}

function Footer({ connectors }: { connectors: Connector[] }) {
  const sprocket = useSprocketSession()
  const openSettings = useApp((s) => s.openSettings)
  // Sprocket is named only when it answers: otherwise Difflet is a pull request client and nothing more
  const sprocketState = sprocket.data?.reachable ? 'Sprocket connected' : null
  const hosts = connectors.length === 0 ? 'No connector' : connectors.length === 1 ? `${connectors[0].login} on ${connectors[0].name}` : `${connectors.length} connectors`
  return (
    <div className="flex items-center gap-2.5 border-t px-3.5 py-2.5">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm">{hosts}</span>
        {sprocketState && <span className="truncate text-xs text-muted-foreground">{sprocketState}</span>}
      </span>
      <Button variant="ghost" size="icon" aria-label="Settings" title="Settings" onClick={() => openSettings()}>
        <Settings className="size-4" />
      </Button>
    </div>
  )
}

export function PrList() {
  const { tab, filters, order, panel, setTab, setOrder, setFilters, clearFilters, togglePanel } = useListPrefs()
  const setPalette = useApp((s) => s.setPalette)
  const connectors = useConnectors()
  const all = useMemo(() => connectors.data ?? [], [connectors.data])
  const connected = all.length > 0
  // "All" lists the repositories you follow: those linked in Settings and those of the pull requests you review or wrote
  const followed = useFollowedRepos(connected && tab === 'all')
  const repoCount = Object.values(followed.repos).reduce((n, list) => n + list.length, 0)
  const list = usePrList(tab, connected && (tab !== 'all' || (followed.ready && repoCount > 0)), followed.repos)
  const picked = useApp((s) => s.picked)
  const pick = useApp((s) => s.pick)
  const openSettings = useApp((s) => s.openSettings)
  const byId = useMemo(() => new Map(all.map((c) => [c.id, c])), [all])

  const items = useMemo(() => (list.data ?? []).flatMap((part) => part.items), [list.data])
  const ci = useChecks(items, all)
  const shown = useMemo(() => sortList(filterList(items, ci.checks, filters), order, ci.checks), [items, ci.checks, filters, order])
  const failed = (list.data ?? []).filter((part) => part.error)
  // A host may have more than what was read: the list then says so, as filters and order only see what was read
  const cut = (list.data ?? []).some((part) => part.cut)
  const warnings = (list.data ?? []).flatMap((part) => part.warnings.map((w) => ({ connector: part.connector, text: w })))
  // Filtering or ordering by CI before it is known would show the wrong rows without saying
  const ciWanted = filters.ci !== 'any' || order === 'ci'
  const active = activeCount(filters)
  const hidden = items.length - shown.length
  const noRepos = tab === 'all' && followed.ready && repoCount === 0
  const waiting = tab === 'all' ? !followed.ready || (repoCount > 0 && list.isPending) : list.isPending

  let body
  if (connectors.isPending) {
    body = <Spinner className="m-auto size-8" />
  } else if (!connected) {
    body = (
      <div className="m-auto flex max-w-64 flex-col items-center gap-3 p-6 text-center text-sm text-muted-foreground">
        Connect GitHub, GitHub Enterprise or GitLab to see your pull requests.
        <Button onClick={() => openSettings('accounts')}>Add a connector</Button>
      </div>
    )
  } else if (noRepos) {
    body = (
      <div className="m-auto flex max-w-72 flex-col items-center gap-3 p-6 text-center text-sm text-muted-foreground">
        No repository to list yet. All shows every open pull request of the repositories you review or write in, and of those you link in Settings.
        <Button variant="outline" onClick={() => openSettings('repositories')}>
          Link a repository
        </Button>
      </div>
    )
  } else if (waiting) {
    body = <Spinner className="m-auto size-8" />
  } else if (list.error) {
    body = (
      <div className="m-auto flex max-w-72 flex-col items-center gap-3 p-6 text-center text-sm text-muted-foreground">
        {messageOf(list.error)}
        <Button variant="outline" onClick={() => void list.refetch()}>
          Retry
        </Button>
      </div>
    )
  } else if (shown.length === 0) {
    body = <p className="m-auto p-6 text-center text-sm text-muted-foreground">{items.length > 0 ? 'Nothing matches the filters.' : 'Nothing here.'}</p>
  } else {
    body = (
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {shown.map((pr) => (
          <Row
            key={prKeyOf(pr)}
            pr={pr}
            checks={pr.state === 'open' ? checksOf(pr, ci.checks) : null}
            connector={all.length > 1 ? byId.get(pr.connector) : undefined}
            current={picked?.connector === pr.connector && picked.repo === pr.repo && picked.number === pr.number}
            onPick={() => pick({ connector: pr.connector, repo: pr.repo, number: pr.number })}
          />
        ))}
      </ul>
    )
  }

  const notes: ReactNode[] = []
  if (hidden > 0) {
    notes.push(
      <span key="hidden">
        {hidden} hidden by filters ·{' '}
        <button type="button" className="text-[var(--action)] underline-offset-2 hover:underline" onClick={clearFilters}>
          Clear
        </button>
      </span>,
    )
  }
  if (cut) notes.push(<span key="cut">Only the most recently updated were read ({items.length}): there are more. Filters and order apply to those.</span>)
  if (tab === 'all' && followed.partial) notes.push(<span key="partial">To review or Mine couldn't be read: some repositories may be missing here.</span>)
  warnings.forEach((w, i) =>
    notes.push(
      <span key={`w${i}`}>
        {all.length > 1 && <span className="font-medium text-foreground">{byId.get(w.connector)?.name ?? 'A connector'}: </span>}
        {w.text}
      </span>,
    ),
  )
  if (ci.error) notes.push(<span key="ci">CI status isn't shown: {messageOf(ci.error)}</span>)
  else if (ci.more) notes.push(<span key="cimore">CI status is shown for the most recently updated pull requests only.</span>)
  else if (ciWanted && ci.pending) notes.push(<span key="ciwait">CI status is still being read: the list may change.</span>)
  for (const part of failed) {
    notes.push(
      <button key={part.connector} type="button" className="text-left hover:text-foreground" onClick={() => openSettings('accounts')}>
        <span className="font-medium text-foreground">{byId.get(part.connector)?.name ?? 'A connector'}:</span> {part.error?.message}
      </button>,
    )
  }

  return (
    <>
      <div className="flex flex-col gap-2 border-b p-3">
        <button
          type="button"
          onClick={() => setPalette(true)}
          className="flex h-8 items-center gap-2 rounded-md border bg-background px-2 text-left text-sm text-muted-foreground hover:bg-accent/60"
        >
          <Search className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 truncate">Search pull requests…</span>
          <kbd className="rounded border px-1.5 py-0.5 text-[0.7rem]">Ctrl K</kbd>
        </button>
        <div className="flex items-center gap-2">
          <div role="tablist" aria-label="Lists" className="flex rounded-md bg-muted p-0.5">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                title={t.title}
                onClick={() => setTab(t.id)}
                className={cn('rounded px-2 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground', tab === t.id && 'bg-background text-foreground shadow-sm')}
              >
                {t.label}
              </button>
            ))}
          </div>
          {list.isFetching && !waiting && <Spinner className="size-3.5" label="Refreshing" />}
          <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground" title={hidden > 0 ? `${shown.length} shown of ${items.length}` : undefined}>
            {list.data && !waiting && !noRepos ? (hidden > 0 ? `${shown.length} of ${items.length}` : shown.length) : ''}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-expanded={panel}
            aria-controls={panel ? 'list-filters' : undefined}
            onClick={togglePanel}
            className={cn('flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs text-muted-foreground hover:bg-accent/60', active > 0 && 'border-foreground/40 text-foreground')}
          >
            <ListFilter className="size-3.5" aria-hidden />
            Filter
            {active > 0 && <span className="rounded-full bg-foreground px-1.5 text-[0.65rem] leading-4 font-semibold text-background">{active}</span>}
            <ChevronDown className={cn('size-3 transition-transform', panel && 'rotate-180')} aria-hidden />
          </button>
          {active > 0 && (
            <button type="button" aria-label="Clear the filters" title="Clear the filters" onClick={clearFilters} className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent/60 hover:text-foreground">
              <X className="size-3.5" />
            </button>
          )}
          <select
            aria-label="Order"
            value={order}
            onChange={(e) => setOrder(e.target.value as Order)}
            className="ml-auto h-7 min-w-0 rounded-md border bg-background px-1.5 text-xs text-muted-foreground"
          >
            {ORDERS.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {panel && <FilterPanel items={items} filters={filters} set={setFilters} />}
      {notes.length > 0 && (
        <div className="flex flex-col gap-1 border-b bg-muted/40 px-3.5 py-2 text-xs text-muted-foreground" role="status">
          {notes}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
      <Footer connectors={all} />
    </>
  )
}
