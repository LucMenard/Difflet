import { GitPullRequest, GitPullRequestDraft, GitMerge, Search, Settings } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { messageOf, type ListTab, type PrSummary } from '@/lib/api'
import { ago } from '@/lib/dates'
import { useGitHubSession, usePrList, useSprocketSession } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'

const TABS: { id: ListTab; label: string }[] = [
  { id: 'review', label: 'To review' },
  { id: 'mine', label: 'Mine' },
  { id: 'done', label: 'Done' },
]

function PrIcon({ pr }: { pr: PrSummary }) {
  if (pr.state === 'merged') return <GitMerge aria-label="Merged" className="size-3.5 text-[oklch(55.8%_0.288_302.321)]" />
  if (pr.draft) return <GitPullRequestDraft aria-label="Draft" className="size-3.5 text-muted-foreground" />
  if (pr.state === 'closed') return <GitPullRequest aria-label="Closed" className="size-3.5 text-[var(--sev-high)]" />
  return <GitPullRequest aria-label="Open" className="size-3.5 text-[var(--ok)]" />
}

function Row({ pr, current, onPick }: { pr: PrSummary; current: boolean; onPick: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        aria-current={current ? 'true' : undefined}
        className={cn(
          'flex w-full flex-col gap-1 border-b px-3.5 py-2.5 text-left transition-colors hover:bg-accent/60',
          current && 'bg-accent',
        )}
      >
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <PrIcon pr={pr} />
          <span className="truncate font-mono">
            {pr.repo}#{pr.number}
          </span>
          <span className="ml-auto shrink-0">{ago(pr.updatedAt)}</span>
        </span>
        <span className="line-clamp-2 text-sm font-medium">{pr.title}</span>
        <span className="text-xs text-muted-foreground">{pr.author ?? 'unknown'}</span>
      </button>
    </li>
  )
}

function Footer() {
  const github = useGitHubSession()
  const sprocket = useSprocketSession()
  const openSettings = useApp((s) => s.openSettings)
  const who = github.data?.name ?? github.data?.login
  const sprocketState = sprocket.data ? (sprocket.data.reachable ? 'Sprocket connected' : 'Sprocket not answering') : 'Sprocket not set up'
  return (
    <div className="flex items-center gap-2.5 border-t px-3.5 py-2.5">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm">{who ?? 'Not signed in'}</span>
        <span className="truncate text-xs text-muted-foreground">
          {github.data ? 'GitHub' : 'GitHub not set up'} · {sprocketState}
        </span>
      </span>
      <Button variant="ghost" size="icon" aria-label="Settings" title="Settings" onClick={() => openSettings()}>
        <Settings className="size-4" />
      </Button>
    </div>
  )
}

export function PrList() {
  const [tab, setTab] = useState<ListTab>('review')
  const [filter, setFilter] = useState('')
  const github = useGitHubSession()
  const signedIn = !!github.data
  const list = usePrList(tab, signedIn)
  const picked = useApp((s) => s.picked)
  const pick = useApp((s) => s.pick)
  const openSettings = useApp((s) => s.openSettings)

  const shown = useMemo(() => {
    const words = filter.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return (list.data ?? []).filter((pr) => {
      const text = `${pr.repo}#${pr.number} ${pr.title} ${pr.author ?? ''}`.toLowerCase()
      return words.every((w) => text.includes(w))
    })
  }, [list.data, filter])

  let body
  if (github.isPending) {
    body = <Spinner className="m-auto size-8" />
  } else if (!signedIn) {
    body = (
      <div className="m-auto flex max-w-64 flex-col items-center gap-3 p-6 text-center text-sm text-muted-foreground">
        {github.error ? messageOf(github.error) : 'Paste a GitHub token to see your pull requests.'}
        <Button onClick={() => openSettings('accounts')}>Open Settings</Button>
      </div>
    )
  } else if (list.isPending) {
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
    body = <p className="m-auto p-6 text-sm text-muted-foreground">{filter ? 'Nothing matches.' : 'Nothing here.'}</p>
  } else {
    body = (
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {shown.map((pr) => (
          <Row
            key={`${pr.repo}#${pr.number}`}
            pr={pr}
            current={picked?.repo === pr.repo && picked.number === pr.number}
            onPick={() => pick({ repo: pr.repo, number: pr.number })}
          />
        ))}
      </ul>
    )
  }

  return (
    <>
      <div className="flex flex-col gap-2 border-b p-3">
        <label className="flex h-8 items-center gap-2 rounded-md border bg-background px-2 text-sm text-muted-foreground focus-within:border-ring">
          <Search className="size-4 shrink-0" aria-hidden />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter pull requests…"
            aria-label="Filter pull requests"
            className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
        <div className="flex items-center gap-2">
          <div role="tablist" aria-label="Lists" className="flex rounded-md bg-muted p-0.5">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={cn(
                  'rounded px-2.5 py-1 text-xs font-medium text-muted-foreground',
                  tab === t.id && 'bg-background text-foreground shadow-sm',
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
          {list.isFetching && !list.isPending && <Spinner className="size-3.5" label="Refreshing" />}
          <span className="ml-auto text-xs text-muted-foreground">{list.data ? shown.length : ''}</span>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
      <Footer />
    </>
  )
}
