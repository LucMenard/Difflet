import { useQueryClient } from '@tanstack/react-query'
import {
  ExternalLink,
  FileDiff,
  GitPullRequest,
  LayoutGrid,
  LayoutList,
  ListFilter,
  MessageCircleQuestion,
  MessageSquarePlus,
  Moon,
  PanelLeft,
  Pencil,
  RefreshCw,
  Search,
  Send,
  Settings,
  Sparkles,
  Sun,
  UserPlus,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Spinner } from '@/components/Spinner'
import { useFixOfferFor, useStartReview, usePr } from '@/features/pr/usePr'
import { messageOf, type ListPart, type PrId, type PrSummary } from '@/lib/api'
import { useLayout } from '@/lib/layout'
import { setTheme, useTheme } from '@/lib/theme'
import { openLink } from '@/lib/links'
import { prKey, reviewWorkflows, useConnectors, useWorkflows } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'

interface Command {
  id: string
  title: string
  sub?: string
  hint?: string
  icon: LucideIcon
  /** Runs it; a promise keeps the palette open until it settles, and shows why it failed */
  run: () => void | Promise<unknown>
}

interface Group {
  label: string
  items: Command[]
}

function matches(command: Command, words: string[]): boolean {
  const text = `${command.title} ${command.sub ?? ''}`.toLowerCase()
  return words.every((w) => text.includes(w))
}

/** The pull requests of the lists read so far, each once */
function usePullRequests(): PrSummary[] {
  const queryClient = useQueryClient()
  return useMemo(() => {
    const seen = new Map<string, PrSummary>()
    for (const [, parts] of queryClient.getQueriesData<ListPart[]>({ queryKey: ['prs'] })) {
      for (const pr of (parts ?? []).flatMap((p) => p.items)) seen.set(`${pr.connector}/${pr.repo}#${pr.number}`, pr)
    }
    return [...seen.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }, [queryClient])
}

/** What can be done from anywhere */
function useGeneralCommands(): Command[] {
  const side = useLayout((s) => s.side)
  const toggleSide = useLayout((s) => s.toggleSide)
  const diffMode = useLayout((s) => s.diffMode)
  const setDiffMode = useLayout((s) => s.setDiffMode)
  const openSettings = useApp((s) => s.openSettings)
  const picked = useApp((s) => s.picked)
  const unpick = useApp((s) => s.unpick)
  const theme = useTheme()
  const dark = theme === 'dark' || (theme === 'system' && document.documentElement.classList.contains('dark'))
  return [
    ...(picked
      ? [
          { id: 'side', title: side ? 'Hide the list' : 'Show the list', hint: 'Ctrl B', icon: PanelLeft, run: toggleSide },
          { id: 'board', title: 'Show the board', sub: 'Close the pull request: reviews by status and repository', icon: LayoutGrid, run: unpick },
        ]
      : []),
    {
      id: 'diff',
      title: diffMode === 'all' ? 'Diff: one file at a time' : 'Diff: all files',
      sub: 'In the Files tab',
      icon: FileDiff,
      run: () => setDiffMode(diffMode === 'all' ? 'one' : 'all'),
    },
    { id: 'theme', title: dark ? 'Switch to light theme' : 'Switch to dark theme', icon: dark ? Sun : Moon, run: () => setTheme(dark ? 'light' : 'dark') },
    { id: 'settings', title: 'Settings', sub: 'Connectors, Sprocket, repositories', hint: 'Ctrl ,', icon: Settings, run: () => openSettings() },
  ]
}

function PaletteUI({ groups, onClose }: { groups: Group[]; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [running, setRunning] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return groups
      .map((g) => ({ label: g.label, items: g.items.filter((c) => matches(c, words)).slice(0, g.label === 'Pull requests' ? 6 : 20) }))
      .filter((g) => g.items.length > 0)
  }, [groups, query])
  const flat = shown.flatMap((g) => g.items)
  const at = Math.min(active, Math.max(0, flat.length - 1))

  const run = (command: Command) => {
    setError(null)
    const result = command.run()
    if (result instanceof Promise) {
      setRunning(command.id)
      result.then(onClose, (e: unknown) => {
        setRunning(null)
        setError(messageOf(e))
      })
    } else {
      onClose()
    }
  }

  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at])

  return (
    <div className="fade fixed inset-0 top-[var(--chrome)] z-50 flex items-start justify-center bg-scrim px-4 pt-10" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Command palette" className="pop flex max-h-[70vh] w-full max-w-[37.5rem] flex-col overflow-hidden rounded-[22px] bg-popover p-2.5 shadow-float">
        <div className="flex h-12 shrink-0 items-center gap-3 rounded-[14px] bg-muted px-3">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActive(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                // The palette alone: a dialog under it stays open
                e.stopPropagation()
                onClose()
              } else if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActive(Math.min(flat.length - 1, at + 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActive(Math.max(0, at - 1))
              } else if (e.key === 'Enter' && flat[at] && !running) {
                e.preventDefault()
                run(flat[at])
              }
            }}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={flat[at] ? `palette-${flat[at].id}` : undefined}
            aria-label="Search pull requests or commands"
            placeholder="Search pull requests, or type a command…"
            className="h-11 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <kbd className="rounded border px-1.5 py-0.5 text-[0.7rem] text-muted-foreground">Esc</kbd>
        </div>
        <div ref={list} id="palette-list" role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {flat.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">Nothing matches “{query}”.</p>}
          {shown.map((group) => (
            <div key={group.label} role="group" aria-label={group.label}>
              <div className="px-2.5 pt-2 pb-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase">{group.label}</div>
              {group.items.map((command) => {
                const index = flat.indexOf(command)
                const Icon = command.icon
                return (
                  <button
                    key={command.id}
                    id={`palette-${command.id}`}
                    type="button"
                    role="option"
                    aria-selected={index === at}
                    data-active={index === at}
                    disabled={!!running}
                    onMouseMove={() => setActive(index)}
                    onClick={() => run(command)}
                    className={cn('flex min-h-11 w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left', index === at && 'bg-accent')}
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-muted text-muted-foreground" aria-hidden>
                      {running === command.id ? <Spinner /> : <Icon className="size-4" />}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm">{command.title}</span>
                      {command.sub && <span className="truncate text-xs text-muted-foreground">{command.sub}</span>}
                    </span>
                    {command.hint && <kbd className="shrink-0 rounded border px-1.5 py-0.5 text-[0.7rem] text-muted-foreground">{command.hint}</kbd>}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        <div className="flex gap-4 border-t px-3.5 py-2 text-xs text-muted-foreground">
          {error ? <span className="text-[var(--sev-high)]">{error}</span> : (
            <>
              <span>↑↓ move</span>
              <span>Enter run</span>
              <span>Esc close</span>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function usePrGroup(): Group {
  const prs = usePullRequests()
  const connectors = useConnectors()
  const pick = useApp((s) => s.pick)
  const names = new Map((connectors.data ?? []).map((c) => [c.id, c.name]))
  const several = (connectors.data?.length ?? 0) > 1
  return {
    label: 'Pull requests',
    items: prs.map((pr) => ({
      id: `pr-${pr.connector}-${pr.repo}-${pr.number}`,
      title: pr.title,
      sub: `${pr.repo}${pr.url.includes('/merge_requests/') ? '!' : '#'}${pr.number} · ${pr.author ?? 'unknown'}${several ? ` · ${names.get(pr.connector) ?? ''}` : ''}`,
      icon: GitPullRequest,
      run: () => pick({ connector: pr.connector, repo: pr.repo, number: pr.number }),
    })),
  }
}

/** The palette with a pull request open: what can be done on it comes first */
function PaletteForPr({ id, onClose }: { id: PrId; onClose: () => void }) {
  const state = usePr(id)
  const pr = state.detail.data
  const queryClient = useQueryClient()
  const workflows = useWorkflows(state.connected)
  const start = useStartReview(pr, state.busy)
  const explain = useApp((s) => s.explain)
  const openSubmit = useApp((s) => s.openSubmit)
  const setTab = useApp((s) => s.setTab)
  const tab = useApp((s) => s.tab)
  const viewing = useApp((s) => s.viewingFile)
  const offer = useFixOfferFor(state, pr)
  const prGroup = usePrGroup()
  const general = useGeneralCommands()

  const actions: Command[] = []
  if (pr) {
    const open = pr.state === 'OPEN'
    // What Sprocket offers is listed only when it answers
    if (state.connected && open && !state.busy && !state.fix.data) {
      for (const w of reviewWorkflows(workflows.data)) {
        actions.push({
          id: `review-${w.id}`,
          title: `Review with Sprocket: ${w.name}`,
          sub: w.description ?? undefined,
          icon: Sparkles,
          run: () => start.mutateAsync(w.id).then(() => setTab('overview')),
        })
      }
    }
    if (state.connected) {
      actions.push({ id: 'explain', title: 'Explain this pull request', sub: 'Ask an agent about it as a whole', icon: MessageCircleQuestion, run: () => explain({ kind: 'pr' }) })
    }
    if (open) actions.push({ id: 'submit', title: 'Publish review…', sub: 'Publish your comments, approve or request changes', icon: Send, run: () => openSubmit('comment') })
    // What a drop does, from the keyboard too
    const app = useApp.getState
    if (open && !pr.crossRepository && offer && !offer.off) {
      actions.push({ id: 'change', title: 'Ask for a change…', sub: 'An agent edits the code, here or on the branch', icon: Pencil, run: () => app().askChange(pr) })
      if (tab === 'files' && viewing)
        actions.push({ id: 'change-file', title: `Ask for a change to ${viewing.split('/').pop()}…`, sub: 'The agent only edits this file', icon: Pencil, run: () => app().askChange(pr, false, { file: viewing }) })
    }
    if (open) {
      actions.push(
        { id: 'reviewers', title: 'Request a review…', sub: 'From a group, a favourite or someone else', icon: UserPlus, run: () => app().openReviewers(pr) },
        { id: 'status', title: 'Set the status…', sub: 'Your status, by hand or automatic', icon: ListFilter, run: () => app().openStatusMenu(pr) },
      )
      if (tab === 'files' && viewing)
        actions.push({ id: 'comment-file', title: `Comment on ${viewing.split('/').pop()}`, sub: 'A comment on the whole file, published with your review', icon: MessageSquarePlus, run: () => app().commentOnFile(viewing) })
    }
    actions.push(
      tab === 'files'
        ? { id: 'overview', title: 'Show the overview', icon: LayoutList, run: () => setTab('overview') }
        : { id: 'files', title: 'Show the files', sub: 'The diff, where you comment on lines', icon: FileDiff, run: () => setTab('files') },
      { id: 'browser', title: 'Open in the browser', sub: pr.url, icon: ExternalLink, run: () => openLink(pr.url) },
      {
        id: 'refresh',
        title: 'Refresh',
        icon: RefreshCw,
        run: () => {
          for (const what of ['pr', 'files', 'runs']) void queryClient.invalidateQueries({ queryKey: [what, ...prKey(id)] })
        },
      },
    )
  }
  const ref = pr ? `${pr.repo}${pr.url.includes('/merge_requests/') ? '!' : '#'}${pr.number}` : 'this pull request'
  return <PaletteUI onClose={onClose} groups={[{ label: `Actions on ${ref}`, items: actions }, prGroup, { label: 'LeafDiff', items: general }]} />
}

function PaletteBare({ onClose }: { onClose: () => void }) {
  const prGroup = usePrGroup()
  const general = useGeneralCommands()
  return <PaletteUI onClose={onClose} groups={[prGroup, { label: 'LeafDiff', items: general }]} />
}

/** Ctrl K: find a pull request, or run an action on the one that is open */
export function CommandPalette() {
  const picked = useApp((s) => s.picked)
  const setPalette = useApp((s) => s.setPalette)
  const close = () => setPalette(false)
  return picked ? <PaletteForPr id={picked} onClose={close} /> : <PaletteBare onClose={close} />
}
