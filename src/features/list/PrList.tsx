import {
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock,
  Folder,
  GitMerge,
  GitMergeConflict,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  ListFilter,
  MessageSquareWarning,
  ThumbsUp,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { dragSource, useDragging } from '@/features/drag/source'
import { messageOf, type Connector, type Label, type ListTab, type PrSummary } from '@/lib/api'
import { CHECKS } from '@/lib/checks'
import { keyOf } from '@/lib/drag'
import { ago } from '@/lib/dates'
import { useLayout } from '@/lib/layout'
import { useListPrefs } from '@/lib/listPrefs'
import {
  activeCount,
  checksOf,
  ciOf,
  facets,
  filterList,
  groupList,
  laneList,
  ORDERS,
  prKeyOf,
  sortList,
  standingCounts,
  standingOf,
  STANDINGS,
  type Ci,
  type Checks,
  type CiFilter,
  type Filters,
  type Lane,
  type Order,
  type RepoGroup,
  type Standing,
} from '@/lib/listing'
import { LOCAL_STATUSES, STATUS_INFO, statusLanes, statusOf, statusSummary, statusTab, type LocalStatus } from '@/lib/localStatus'
import { useChecks, useConnectors, useFollowedRepos, useLocalFacts, usePrList } from '@/lib/queries'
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

const MERGED = 'oklch(55.8% 0.288 302.321)'
const MUTED = 'var(--muted-foreground)'

/**
 * Where a pull request stands, as an icon on its row and in its repository's overview. The shape says it and the
 * colour only helps: three of them are red. `bar`: its colour in the overview's bar, when the icon's would be too loud.
 */
const STANDING: Record<Standing, { word: string; label: string; count: (n: number) => string; icon: LucideIcon; color: string; bar?: string }> = {
  conflicts: { word: 'Conflicts', label: 'Conflicts', count: (n) => `${n} with conflicts`, icon: GitMergeConflict, color: 'var(--sev-high)' },
  changes: { word: 'Changes requested', label: 'Changes requested', count: (n) => `${n} with changes requested`, icon: MessageSquareWarning, color: 'color-mix(in oklab, var(--sev-high) 50%, var(--sev-medium))' },
  pending: { word: 'Pending', label: 'Pending: waiting for a review', count: (n) => `${n} pending`, icon: Clock, color: 'var(--sev-medium)' },
  approved: { word: 'Approved', label: 'Approved', count: (n) => `${n} approved`, icon: ThumbsUp, color: 'var(--action)' },
  mergeable: { word: 'Mergeable', label: 'Mergeable: approved, no conflicts, CI not failing', count: (n) => `${n} mergeable`, icon: CheckCheck, color: 'var(--ok)' },
  draft: { word: 'Draft', label: 'Draft', count: (n) => `${n} ${n === 1 ? 'draft' : 'drafts'}`, icon: GitPullRequestDraft, color: MUTED, bar: `color-mix(in oklab, ${MUTED} 60%, transparent)` },
  unknown: { word: 'Open', label: 'Open', count: (n) => `${n} open, review state not known`, icon: GitPullRequest, color: MUTED, bar: `color-mix(in oklab, ${MUTED} 25%, transparent)` },
  merged: { word: 'Merged', label: 'Merged', count: (n) => `${n} merged`, icon: GitMerge, color: MERGED },
  closed: { word: 'Closed', label: 'Closed', count: (n) => `${n} closed`, icon: GitPullRequestClosed, color: 'var(--sev-high)' },
}

/** What the checks say, as an icon; a pull request without checks has none */
const CI: Record<Exclude<Ci, 'none'>, { count: (n: number) => string; icon: LucideIcon; color: string }> = {
  failing: { count: (n) => `${n} CI failed`, icon: CircleX, color: 'var(--sev-high)' },
  running: { count: (n) => `${n} CI running`, icon: CircleDashed, color: 'var(--sev-medium)' },
  passing: { count: (n) => `${n} CI passed`, icon: CircleCheck, color: 'var(--ok)' },
}
const CI_SHOWN = ['failing', 'running', 'passing'] as const

/** An icon that says something: named for a screen reader, and on hover */
function Mark({ icon: Icon, label, color, className }: { icon: LucideIcon; label: string; color: string; className?: string }) {
  return (
    <span role="img" aria-label={label} title={label} className={cn('inline-flex shrink-0', className)} style={{ color }}>
      <Icon className="size-3.5" aria-hidden />
    </span>
  )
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

/** The checks of a pull request, as an icon named as the canvas words them: "CI passed", "CI running", "CI failed" */
function CiMark({ state }: { state: string | null }) {
  const kind = ciOf(state)
  if (kind === 'none') return null
  return <Mark icon={CI[kind].icon} label={(state && CHECKS[state]?.ci) || CI[kind].count(1)} color={CI[kind].color} className={kind === 'running' ? 'animate-pulse' : undefined} />
}

/** A pull request under its repository's header, which is where its repository and its connector are named */
function Row({
  pr,
  standing,
  status,
  checks,
  current,
  onPick,
}: {
  pr: PrSummary
  standing: Standing
  /** Your local status, on the tabs that have them */
  status?: LocalStatus
  checks: string | null
  current: boolean
  onPick: () => void
}) {
  const dragging = useDragging(`pr:${keyOf(pr)}`)
  return (
    // The row drags as a whole: its link is what another app would get
    <li {...dragSource(() => ({ kind: 'pr', pr }), pr.url)} className={cn(dragging && 'opacity-45')}>
      <button
        type="button"
        onClick={onPick}
        aria-current={current ? 'true' : undefined}
        className={cn(
          'flex min-h-[2.875rem] w-full flex-col gap-1 rounded-[12px] py-1.5 pr-2.5 pl-3 text-left text-[0.8125rem] transition-colors hover:bg-accent',
          current && 'bg-muted shadow-[inset_0_0_0_1px_var(--line)] hover:bg-muted',
        )}
      >
        <span className="flex items-start gap-1.5">
          <Mark icon={STANDING[standing].icon} label={STANDING[standing].label} color={STANDING[standing].color} className="mt-[0.2rem]" />
          <span className="line-clamp-2 min-w-0 flex-1 font-semibold">
            <span className="mr-1.5 font-mono text-xs font-normal text-muted-foreground">{numberMark(pr.url, pr.number)}</span>
            {pr.title}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 pl-5 text-xs text-muted-foreground">
          <CiMark state={checks} />
          <span className="truncate">{pr.author ?? 'unknown'}</span>
          {status && (
            <span className="ml-auto shrink-0 font-semibold" style={{ color: STATUS_INFO[status].tone }} title={`Your status: ${STATUS_INFO[status].label}`}>
              {STATUS_INFO[status].tag}
            </span>
          )}
          <span className={cn('shrink-0', !status && 'ml-auto')}>{ago(pr.updatedAt)}</span>
        </span>
        {pr.labels.length > 0 && (
          <span className="flex flex-wrap items-center gap-1 pl-5">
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

/**
 * A repository in the list: its name, how many pull requests it has here, and what they add up to: how many stand
 * where (in conflict, with changes requested, pending, approved, mergeable, drafts) and what their CI says, as icons
 * with their counts, then as a bar. A click folds its pull requests away; the overview stays.
 */
function RepoHeader({
  group,
  connector,
  folded,
  current,
  waiting,
  listId,
  onToggle,
}: {
  group: RepoGroup
  /** Named when there are several connectors */
  connector: Connector | undefined
  folded: boolean
  /** The pull request that is open is one of this repository's */
  current: boolean
  /** The state of its pull requests is still being read */
  waiting: boolean
  listId: string
  onToggle: () => void
}) {
  const { counts, ci, items, total } = group
  const stands = STANDINGS.filter((s) => counts[s] > 0)
  // What is counted with an icon: what is known. What nothing is known of only shows as the rest of the bar
  const known = stands.filter((s) => s !== 'unknown')
  const cis = CI_SHOWN.filter((c) => ci[c] > 0)
  const standsSaid = (known.length > 0 ? stands : []).map((s) => STANDING[s].count(counts[s])).join(', ')
  const cisSaid = cis.map((c) => CI[c].count(ci[c])).join(', ')
  const countSaid = items.length < total ? `${items.length} of ${total} pull requests` : `${total} pull ${total === 1 ? 'request' : 'requests'}`
  // Read as one sentence: the icons on screen have no words
  const name = [group.repo, connector?.name, [countSaid, [standsSaid, cisSaid].filter(Boolean).join('; ')].filter(Boolean).join(': ')].filter(Boolean).join(', ')
  return (
    <h3 className="sticky top-0 z-10 bg-card">
      <button
        type="button"
        aria-expanded={!folded}
        aria-controls={folded ? undefined : listId}
        aria-label={name}
        onClick={onToggle}
        className={cn('flex min-h-10 w-full flex-col gap-1.5 rounded-[12px] px-2.5 py-1.5 text-left text-[0.8125rem] transition-colors hover:bg-accent', folded && current && 'bg-accent')}
      >
        <span className="flex items-center gap-2">
          <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-300', !folded && 'rotate-90')} aria-hidden />
          <Folder className="size-[0.9375rem] shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
          <span className="min-w-0 truncate font-semibold" title={group.repo}>
            {group.repo}
          </span>
          {connector && <span className="min-w-0 shrink-[2] truncate text-[0.7rem] font-normal text-muted-foreground">{connector.name}</span>}
          {folded && current && <span className="size-1.5 shrink-0 rounded-full bg-[var(--action)]" title="Holds the open pull request" data-holds-current />}
          <span className="ml-auto min-w-5 shrink-0 rounded-full bg-muted px-1.5 py-px text-center text-xs text-muted-foreground tabular-nums" title={countSaid}>
            {items.length < total ? `${items.length} of ${total}` : total}
          </span>
        </span>
        {(known.length > 0 || cis.length > 0) && (
          <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pl-[2.875rem] text-[0.7rem] leading-4 font-normal text-muted-foreground tabular-nums">
            {known.map((s) => {
              const Icon = STANDING[s].icon
              return (
                <span key={s} data-count={s} className="inline-flex items-center gap-1" title={STANDING[s].count(counts[s])}>
                  <Icon className="size-3" style={{ color: STANDING[s].color }} aria-hidden />
                  {counts[s]}
                </span>
              )
            })}
            {cis.length > 0 && (
              // The CI apart from where they stand: on the right, and together when the line wraps
              <span className="ml-auto inline-flex items-center gap-2.5">
                {cis.map((c) => {
                  const Icon = CI[c].icon
                  return (
                    <span key={c} data-count={`ci-${c}`} className="inline-flex items-center gap-1" title={CI[c].count(ci[c])}>
                      <Icon className="size-3" style={{ color: CI[c].color }} aria-hidden />
                      {ci[c]}
                    </span>
                  )
                })}
              </span>
            )}
          </span>
        )}
        {waiting ? (
          <span className="pl-[2.875rem]">
            <span className="block h-[3px] animate-pulse rounded-full bg-muted-foreground/25" title="The state of its pull requests is being read" data-bar="waiting" />
          </span>
        ) : known.length > 0 ? (
          <span className="pl-[2.875rem]">
            <span className="flex h-[3px] gap-0.5 overflow-hidden rounded-full" title={standsSaid} data-bar={standsSaid}>
              {stands.map((s) => (
                <span key={s} className="min-w-1" style={{ flexGrow: counts[s], background: STANDING[s].bar ?? STANDING[s].color }} />
              ))}
            </span>
          </span>
        ) : null}
      </button>
    </h3>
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
function FilterPanel({
  items,
  checks,
  filters,
  set,
  status,
}: {
  items: PrSummary[]
  checks: Checks
  filters: Filters
  set: (patch: Partial<Filters>) => void
  /** Your local statuses, on the tabs that have them */
  status?: (pr: PrSummary) => LocalStatus
}) {
  const f = useMemo(() => facets(items), [items])
  // Where pull requests stand: offered where at least one does, plus what was chosen before
  const stood = standingCounts(items, checks)
  const stands = STANDINGS.filter((id) => stood.some((s) => s.id === id) || filters.standings.includes(id)).map((id) => ({ id, count: stood.find((s) => s.id === id)?.count ?? 0 }))
  // A choice kept from before, that the list no longer has: shown, so it can be turned off
  const repos = [...f.repos, ...filters.repos.filter((key) => !f.repos.some((r) => r.key === key)).map((key) => ({ key, repo: key.slice(key.indexOf('/') + 1), count: 0 }))]
  const labels = [...f.labels, ...filters.labels.filter((name) => !f.labels.some((l) => l.name === name)).map((name) => ({ name, color: null, count: 0 }))]
  const authors = [...f.authors, ...filters.authors.filter((name) => !f.authors.some((a) => a.name === name)).map((name) => ({ name, count: 0 }))]
  const group = 'flex flex-col gap-1'
  const heading = 'text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase'
  return (
    <div id="list-filters" className="pop mb-2 flex max-h-[50vh] flex-col gap-2.5 overflow-y-auto rounded-[14px] bg-muted p-3">
      <input
        value={filters.text}
        onChange={(e) => set({ text: e.target.value })}
        placeholder="Title, number, author, label…"
        aria-label="Filter by text"
        className="h-8 rounded-[10px] bg-card px-2.5 text-xs outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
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
      {status && (
        <div className={group}>
          <span className={heading} id="filter-yours">
            Your status
          </span>
          <div role="group" aria-labelledby="filter-yours" className="flex flex-wrap gap-1">
            {LOCAL_STATUSES.map((s) => {
              const count = items.filter((pr) => pr.state === 'open' && status(pr) === s).length
              if (count === 0 && !filters.statuses.includes(s)) return null
              return (
                <Toggle key={s} on={filters.statuses.includes(s)} onClick={() => set({ statuses: toggled(filters.statuses, s) as LocalStatus[] })} title={STATUS_INFO[s].hint}>
                  <span className="size-2 shrink-0 rounded-full" style={{ background: STATUS_INFO[s].tone }} aria-hidden />
                  <span className="truncate">{STATUS_INFO[s].label}</span>
                  <span className="opacity-60">{count}</span>
                </Toggle>
              )
            })}
          </div>
        </div>
      )}
      {stands.length > 1 || filters.standings.length > 0 ? (
        <div className={group}>
          <span className={heading} id="filter-status">
            Status
          </span>
          {/* Each icon with its name: the list's legend */}
          <div role="group" aria-labelledby="filter-status" className="flex flex-wrap gap-1">
            {stands.map(({ id, count }) => {
              const Icon = STANDING[id].icon
              return (
                <Toggle key={id} on={filters.standings.includes(id)} onClick={() => set({ standings: toggled(filters.standings, id) as Standing[] })} title={STANDING[id].label}>
                  <Icon className="size-3 shrink-0" style={{ color: STANDING[id].color }} aria-hidden />
                  <span className="truncate">{STANDING[id].word}</span>
                  <span className="opacity-60">{count}</span>
                </Toggle>
              )
            })}
          </div>
        </div>
      ) : null}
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

/** A column's colour: its dot on the board */
const LANE_TONE: Record<Lane, string> = {
  review: 'var(--t-n)',
  changes: 'var(--t-w)',
  approved: 'var(--t-d)',
  blocked: 'var(--t-f)',
  closed: MERGED,
}

/** A column of the board: where pull requests stand on their host, or your local status */
interface BoardLane {
  id: string
  label: string
  help: string
  tone: string
  items: PrSummary[]
}

/** A pull request on the board: a card that opens it, and drags as its row does */
function Card({ pr, standing, checks, onPick }: { pr: PrSummary; standing: Standing; checks: string | null; onPick: () => void }) {
  const dragging = useDragging(`pr:${keyOf(pr)}`)
  return (
    <li {...dragSource(() => ({ kind: 'pr', pr }), pr.url)} className={cn(dragging && 'opacity-45')}>
      <button
        type="button"
        onClick={onPick}
        className="flex w-full flex-col gap-2 rounded-[12px] bg-card p-3 text-left shadow-[0_0_0_1px_var(--line)] transition-[transform,box-shadow] duration-300 hover:-translate-y-0.5 hover:shadow-[0_0_0_1px_var(--line),var(--shadow)]"
      >
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          <Mark icon={STANDING[standing].icon} label={STANDING[standing].label} color={STANDING[standing].color} />
          <span className="font-mono">{numberMark(pr.url, pr.number)}</span>
          <span className="ml-auto flex items-center gap-1.5">
            <CiMark state={checks} />
            {ago(pr.updatedAt)}
          </span>
        </span>
        <span className="text-[0.8125rem] leading-[1.35] font-semibold">{pr.title}</span>
        <span className="truncate text-xs text-muted-foreground">{pr.author ?? 'unknown'}</span>
        {pr.labels.length > 0 && (
          <span className="flex flex-wrap items-center gap-1">
            {pr.labels.slice(0, ROW_LABELS).map((l) => (
              <LabelChip key={l.name} label={l} />
            ))}
            {pr.labels.length > ROW_LABELS && <span className="text-[0.7rem] text-muted-foreground">+{pr.labels.length - ROW_LABELS}</span>}
          </span>
        )}
      </button>
    </li>
  )
}

/**
 * The board (V3), when no pull request is open: one column per lane (`laneOf`), and in each the repositories that have
 * pull requests there, folding as they do in the list.
 */
function Board({
  lanes,
  checks,
  folded,
  setFolded,
  onPick,
}: {
  lanes: BoardLane[]
  checks: Checks
  folded: string[]
  setFolded: (keys: string[], fold: boolean) => void
  onPick: (pr: PrSummary) => void
}) {
  return (
    <div className="min-h-0 flex-1 overflow-auto px-0.5 pb-0.5">
      <div
        className="grid items-start gap-2.5 pt-1"
        style={{ gridTemplateColumns: `repeat(${lanes.length}, minmax(0, 1fr))`, minWidth: `${Math.max(55, lanes.length * 11)}rem` }}
      >
        {lanes.map((lane) => {
          const groups = groupList(lane.items, checks)
          return (
            <section key={lane.id} aria-label={`${lane.label}: ${lane.items.length}`} className="flex flex-col gap-1 rounded-[16px] bg-muted p-2.5">
              <h2 className="flex items-center gap-2 px-1.5 pt-0.5 pb-1.5 text-[0.8125rem] font-semibold" title={lane.help}>
                <span className="size-2 rounded-full" style={{ background: lane.tone }} aria-hidden />
                {lane.label}
                <span className="ml-auto font-medium text-muted-foreground tabular-nums">{lane.items.length}</span>
              </h2>
              {groups.map((g) => {
                const isFolded = folded.includes(g.key)
                const listId = `lane-${lane.id}-${g.key}`
                return (
                  <div key={g.key} className="flex flex-col">
                    <button
                      type="button"
                      aria-expanded={!isFolded}
                      aria-controls={isFolded ? undefined : listId}
                      onClick={() => setFolded([g.key], !isFolded)}
                      className="flex min-h-[1.875rem] w-full items-center gap-1.5 rounded-[8px] px-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent"
                    >
                      <ChevronRight className={cn('size-3 shrink-0 transition-transform duration-300', !isFolded && 'rotate-90')} aria-hidden />
                      <Folder className="size-[0.8125rem] shrink-0" strokeWidth={1.8} aria-hidden />
                      <span className="min-w-0 flex-1 truncate font-semibold" title={g.repo}>
                        {g.repo}
                      </span>
                      <span className="tabular-nums">{g.items.length}</span>
                    </button>
                    {!isFolded && (
                      <ul id={listId} className="mb-1.5 flex flex-col gap-1.5">
                        {g.items.map((pr) => (
                          <Card key={prKeyOf(pr)} pr={pr} standing={standingOf(pr, checks)} checks={pr.state === 'open' ? checksOf(pr, checks) : null} onPick={() => onPick(pr)} />
                        ))}
                      </ul>
                    )}
                  </div>
                )
              })}
              {lane.items.length === 0 && <span className="px-1.5 py-3.5 text-center text-xs text-muted-foreground">Nothing here</span>}
            </section>
          )
        })}
      </div>
    </div>
  )
}

/** The tabs as the canvas's chips: one pressed */
const chip = (on: boolean) =>
  cn('h-7 rounded-full px-2.5 text-xs font-medium whitespace-nowrap transition-colors', on ? 'bg-foreground text-card' : 'bg-muted text-muted-foreground hover:text-foreground')

/** A two-way switch, as the canvas draws them */
const seg = (on: boolean) => cn('h-7 rounded-[8px] px-2.5 text-xs font-semibold transition-colors', on ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')

/**
 * Reviews: the pull requests of a tab, grouped by repository. Beside an open pull request it is a list; with none open
 * (`wide`) it takes the width and shows the board, or the list if you prefer it.
 */
export function PrList({ wide = false }: { wide?: boolean }) {
  const { tab, filters, order, panel, folded, setTab, setOrder, setFilters, clearFilters, togglePanel, setFolded } = useListPrefs()
  const closedView = useLayout((s) => s.closedView)
  const setClosedView = useLayout((s) => s.setClosedView)
  const showBoard = wide && closedView === 'board'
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
  // Your local statuses, on the tabs of pull requests you review
  const withStatus = statusTab(tab)
  const openItems = useMemo(() => items.filter((pr) => pr.state === 'open'), [items])
  const facts = useLocalFacts(openItems, connected && withStatus)
  const status = useMemo(() => (withStatus ? (pr: PrSummary) => statusOf(pr, facts, ci.checks).status : undefined), [withStatus, facts, ci.checks])
  const shown = useMemo(() => sortList(filterList(items, ci.checks, filters, status), order, ci.checks), [items, ci.checks, filters, order, status])
  const lanes: BoardLane[] = useMemo(
    () =>
      status
        ? statusLanes(shown, status).map((l) => ({ id: l.id, label: STATUS_INFO[l.id].label, help: STATUS_INFO[l.id].hint, tone: STATUS_INFO[l.id].tone, items: l.items }))
        : laneList(shown, ci.checks).map((l) => ({ ...l, tone: LANE_TONE[l.id] })),
    [status, shown, ci.checks],
  )
  // One group per repository, from what the filters left: a header never counts rows that aren't under it
  const groups = useMemo(() => groupList(shown, ci.checks, items), [shown, ci.checks, items])
  const allFolded = groups.length > 0 && groups.every((g) => folded.includes(g.key))
  const failed = (list.data ?? []).filter((part) => part.error)
  // A host may have more than what was read: the list then says so, as filters and order only see what was read
  const cut = (list.data ?? []).some((part) => part.cut)
  const warnings = (list.data ?? []).flatMap((part) => part.warnings.map((w) => ({ connector: part.connector, text: w })))
  // Filtering or ordering by CI before it is known would show the wrong rows without saying
  // The board sorts by them too
  const ciWanted = filters.ci !== 'any' || filters.standings.length > 0 || order === 'ci' || showBoard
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
  } else if (showBoard) {
    body = <Board lanes={lanes} checks={ci.checks} folded={folded} setFolded={setFolded} onPick={(pr) => pick({ connector: pr.connector, repo: pr.repo, number: pr.number })} />
  } else if (shown.length === 0) {
    body = <p className="m-auto p-6 text-center text-sm text-muted-foreground">{items.length > 0 ? 'Nothing matches the filters.' : 'Nothing here.'}</p>
  } else {
    body = (
      <div className="min-h-0 flex-1 overflow-y-auto">
        {groups.map((group) => {
          const isFolded = folded.includes(group.key)
          const listId = `prs-${group.key}`
          return (
            <section key={group.key} aria-label={group.repo}>
              <RepoHeader
                group={group}
                connector={all.length > 1 ? byId.get(group.connector) : undefined}
                folded={isFolded}
                current={picked?.connector === group.connector && picked.repo === group.repo}
                waiting={ci.waiting.includes(group.connector) && group.items.some((pr) => pr.state === 'open')}
                listId={listId}
                onToggle={() => setFolded([group.key], !isFolded)}
              />
              {!isFolded && (
                <ul id={listId} className="flex flex-col gap-0.5 pt-0.5 pb-1.5">
                  {group.items.map((pr) => (
                    <Row
                      key={prKeyOf(pr)}
                      pr={pr}
                      standing={standingOf(pr, ci.checks)}
                      status={status && pr.state === 'open' ? status(pr) : undefined}
                      checks={pr.state === 'open' ? checksOf(pr, ci.checks) : null}
                      current={picked?.connector === pr.connector && picked.repo === pr.repo && picked.number === pr.number}
                      onPick={() => pick({ connector: pr.connector, repo: pr.repo, number: pr.number })}
                    />
                  ))}
                </ul>
              )}
            </section>
          )
        })}
      </div>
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
  if (ci.error) notes.push(<span key="ci">CI and review state aren't shown: {messageOf(ci.error)}</span>)
  else if (ci.more) notes.push(<span key="cimore">CI and review state are shown for the most recently updated pull requests only.</span>)
  else if (ciWanted && ci.pending) notes.push(<span key="ciwait">CI and review state are still being read: the list may change.</span>)
  // The host answered with less than was asked: said, so a missing icon isn't read as "nothing to report"
  if (!ci.error && ci.noReviews) notes.push(<span key="noreviews">Review state and conflicts aren't shown: GitHub gave the CI only.</span>)
  for (const part of failed) {
    notes.push(
      <button key={part.connector} type="button" className="text-left hover:text-foreground" onClick={() => openSettings('accounts')}>
        <span className="font-medium text-foreground">{byId.get(part.connector)?.name ?? 'A connector'}:</span> {part.error?.message}
      </button>,
    )
  }

  // What the list says in one line, under its title: how many stand in each column of the board
  const laneCounts = laneList(shown, ci.checks).filter((l) => l.items.length > 0)
  const said = status ? statusSummary(shown, status) : laneCounts.map((l) => `${l.items.length} ${l.label.toLowerCase()}`).join(' · ')
  const summary = list.data && !waiting && !noRepos ? said : ''

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-0.5 p-2.5">
      <div className="flex items-baseline gap-2.5 px-2 pt-1.5 pb-2">
        <h1 className="text-base font-semibold">Reviews</h1>
        <span className="min-w-0 truncate text-xs text-muted-foreground" title={summary}>
          {summary}
        </span>
        {list.isFetching && !waiting && <Spinner className="size-3.5 self-center" label="Refreshing" />}
      </div>
      <div role="tablist" aria-label="Lists" className="flex flex-wrap gap-1 px-0.5 pb-2">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} title={t.title} onClick={() => setTab(t.id)} className={chip(tab === t.id)}>
            {t.label}
          </button>
        ))}
        <span
          className="ml-auto self-center pr-1.5 text-xs whitespace-nowrap text-muted-foreground tabular-nums"
          title={`${hidden > 0 ? `${shown.length} shown of ${items.length}` : `${shown.length} pull ${shown.length === 1 ? 'request' : 'requests'}`} in ${groups.length} ${groups.length === 1 ? 'repository' : 'repositories'}`}
        >
          {list.data && !waiting && !noRepos ? (hidden > 0 ? `${shown.length} of ${items.length}` : shown.length) : ''}
        </span>
      </div>
      <div className="flex items-center gap-1.5 px-0.5 pb-2">
        <button
          type="button"
          aria-expanded={panel}
          aria-controls={panel ? 'list-filters' : undefined}
          onClick={togglePanel}
          className={cn(
            'flex h-8 items-center gap-1.5 rounded-[10px] bg-muted px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground',
            active > 0 && 'text-foreground shadow-[inset_0_0_0_1px_var(--m2)]',
          )}
        >
          <ListFilter className="size-3.5" aria-hidden />
          Filter
          {active > 0 && <span className="rounded-full bg-foreground px-1.5 text-[0.65rem] leading-4 font-semibold text-background">{active}</span>}
          <ChevronDown className={cn('size-3 transition-transform', panel && 'rotate-180')} aria-hidden />
        </button>
        {active > 0 && (
          <button
            type="button"
            aria-label="Clear the filters"
            title="Clear the filters"
            onClick={clearFilters}
            className="flex size-8 items-center justify-center rounded-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}
        {groups.length > 1 && (
          <button
            type="button"
            aria-label={allFolded ? 'Unfold every repository' : 'Fold every repository'}
            title={allFolded ? 'Unfold every repository' : 'Fold every repository'}
            onClick={() => setFolded(groups.map((g) => g.key), !allFolded)}
            className="flex size-8 shrink-0 items-center justify-center rounded-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {allFolded ? <ChevronsUpDown className="size-3.5" /> : <ChevronsDownUp className="size-3.5" />}
          </button>
        )}
        <select aria-label="Order" value={order} onChange={(e) => setOrder(e.target.value as Order)} className="ml-auto h-8 min-w-0 rounded-[10px] bg-muted px-2 text-xs text-muted-foreground">
          {ORDERS.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
        {wide && (
          <div role="group" aria-label="Show as" className="flex gap-0.5 rounded-[10px] bg-muted p-0.5">
            <button type="button" aria-pressed={closedView === 'board'} onClick={() => setClosedView('board')} className={seg(closedView === 'board')}>
              Board
            </button>
            <button type="button" aria-pressed={closedView === 'list'} onClick={() => setClosedView('list')} className={seg(closedView === 'list')}>
              List
            </button>
          </div>
        )}
      </div>
      {panel && <FilterPanel items={items} checks={ci.checks} filters={filters} set={setFilters} status={status} />}
      {notes.length > 0 && (
        <div className="mb-2 flex flex-col gap-1 rounded-[12px] bg-muted px-3 py-2 text-xs text-muted-foreground" role="status">
          {notes}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
    </div>
  )
}
