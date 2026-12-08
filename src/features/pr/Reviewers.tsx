import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type RefObject } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { api, messageOf, type PrDetail } from '@/lib/api'
import { prKey, useRepoPeople } from '@/lib/queries'
import { useBook } from '@/lib/reviewerBook'
import { groupPicked, pickList, requestedLine, sendLabel, toggleGroup, togglePerson, type Person } from '@/lib/reviewers'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'

/** A reviewer's state in words, and its dot */
const STATES: Record<string, { label: string; tone: string }> = {
  APPROVED: { label: 'approved', tone: 'var(--t-d)' },
  CHANGES_REQUESTED: { label: 'asked for changes', tone: 'var(--t-f)' },
  COMMENTED: { label: 'commented', tone: 'var(--t-n)' },
  REQUESTED: { label: 'asked', tone: 'var(--t-w)' },
  DISMISSED: { label: 'dismissed', tone: 'var(--t-n)' },
}

const chip = (on: boolean) =>
  cn('h-7 rounded-full px-2.5 text-xs font-medium', on ? 'bg-foreground text-card' : 'bg-card text-muted-foreground shadow-[inset_0_0_0_1px_var(--line)] hover:text-foreground')

function PersonChip({ person, on, toggle }: { person: Person; on: boolean; toggle: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={toggle} title={person.name ? `${person.name} (${person.login})` : person.login} className={chip(on)}>
      {person.name ?? person.login}
    </button>
  )
}

/** Who to ask: groups first, then favourites, then everyone else on the repository. Sent on the host at once. */
export function ReviewPicker({ pr, close, done }: { pr: PrDetail; close: () => void; done: (line: string) => void }) {
  const host = pr.url.includes('/merge_requests/') ? 'GitLab' : 'GitHub'
  const queryClient = useQueryClient()
  const openSettings = useApp((s) => s.openSettings)
  const book = useBook(pr.connector)
  const people = useRepoPeople(pr.connector, pr.repo, true)
  const [find, setFind] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const asked = pr.reviewers.filter((r) => r.state === 'REQUESTED').map((r) => r.name)
  const list = pickList(book, people.data ?? null, pr.author, asked, find)
  const send = useMutation({
    mutationFn: () => api.requestReviewers(pr, picked),
    onSuccess: (nowAsked) => {
      done(requestedLine(host, picked, nowAsked))
      void queryClient.invalidateQueries({ queryKey: ['pr', ...prKey(pr)] })
    },
  })
  const nothing = list.groups.length === 0 && list.favourites.length === 0 && list.others.length === 0

  return (
    <section
      id="request-review"
      aria-label="Request a review"
      className="pop flex flex-col gap-3 rounded-[14px] bg-muted p-3.5 shadow-[inset_0_0_0_1px_var(--line)]"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          close()
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm font-semibold">Request a review</span>
          <span className="text-xs text-muted-foreground">The request is sent on {host} right away.</span>
        </span>
        <input
          autoFocus
          type="text"
          aria-label="Find a person"
          placeholder="Find a person…"
          value={find}
          onChange={(e) => setFind(e.target.value)}
          className="h-[2.125rem] w-[11.25rem] rounded-[10px] bg-card px-2.5 text-[0.8125rem] outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
      <div className="flex max-h-[45vh] flex-col gap-3 overflow-y-auto">
        {list.groups.length > 0 && (
          <div role="group" aria-label="Groups" className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-muted-foreground">Groups</span>
            {list.groups.map(({ group, open }) => {
              const on = groupPicked(open, picked)
              const left = group.members.length - open.length
              return (
                <button
                  key={group.id}
                  type="button"
                  aria-pressed={on}
                  disabled={open.length === 0}
                  onClick={() => setPicked((now) => toggleGroup(now, open))}
                  className={cn(
                    'flex min-h-10 w-full items-center gap-2.5 rounded-[10px] bg-card px-3 text-left text-[0.8125rem] disabled:opacity-60',
                    on ? 'shadow-[inset_0_0_0_2px_var(--foreground)]' : 'shadow-[inset_0_0_0_1px_var(--line)]',
                  )}
                >
                  <span className={cn('size-4 shrink-0 rounded-[5px]', on ? 'bg-foreground' : 'border-[1.5px] border-muted-foreground')} aria-hidden />
                  <span className="font-semibold">{group.name || 'Unnamed group'}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{group.members.join(', ') || 'no one yet'}</span>
                  <span className="shrink-0 text-xs text-muted-foreground" title={left > 0 ? `${left} can't be asked here: the author, asked already, or not on this repository` : undefined}>
                    {left > 0 ? `${open.length} of ${group.members.length}` : group.members.length}
                  </span>
                </button>
              )
            })}
          </div>
        )}
        {list.favourites.length > 0 && (
          <div role="group" aria-label="Favourites" className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-muted-foreground">Favourites</span>
            <div className="flex flex-wrap gap-1.5">
              {list.favourites.map((p) => (
                <PersonChip key={p.login} person={p} on={picked.includes(p.login)} toggle={() => setPicked((now) => togglePerson(now, p.login))} />
              ))}
            </div>
          </div>
        )}
        <div role="group" aria-label="Everyone else on this repository" className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold text-muted-foreground">Everyone else on this repository</span>
          {people.isPending ? (
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner /> Asking {host}…
            </span>
          ) : people.error ? (
            <span className="text-xs text-[var(--t-f)]">Not known: {messageOf(people.error)}</span>
          ) : list.others.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {list.others.map((p) => (
                <PersonChip key={p.login} person={p} on={picked.includes(p.login)} toggle={() => setPicked((now) => togglePerson(now, p.login))} />
              ))}
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">{find.trim() ? 'No one else matches.' : 'No one else.'}</span>
          )}
        </div>
        {nothing && find.trim() && !people.isPending && <span className="text-xs text-muted-foreground">No group or person matches “{find.trim()}”.</span>}
      </div>
      {send.error && <span className="text-xs text-[var(--t-f)]">Not requested. {messageOf(send.error)}</span>}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" className="text-[var(--action)]" onClick={() => openSettings('reviewers')}>
          Edit groups and favourites
        </Button>
        <span className="flex-1" />
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button disabled={picked.length === 0 || send.isPending} onClick={() => send.mutate()}>
          {send.isPending && <Spinner />} {sendLabel(picked.length)}
        </Button>
      </div>
    </section>
  )
}

/** The picker and what the last request came to: the pane's, so the picker can sit apart from the row */
export interface ReviewersState {
  open: boolean
  line: string | null
}

/** The pull request's reviewers under its title, each with where they stand, and the button that opens the picker */
export function Reviewers({ pr, state, set, trigger }: { pr: PrDetail; state: ReviewersState; set: (s: ReviewersState) => void; trigger: RefObject<HTMLButtonElement | null> }) {
  const { line } = state
  useEffect(() => {
    if (!line) return
    const t = setTimeout(() => set({ ...state, line: null }), 8000)
    return () => clearTimeout(t)
  }, [line, set, state])

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-0.5 text-xs text-muted-foreground">Reviewers</span>
        {pr.reviewers.length === 0 && <span className="text-xs text-muted-foreground">none yet</span>}
        {pr.reviewers.map((r) => {
          const known = STATES[r.state] ?? { label: r.state.toLowerCase(), tone: 'var(--t-n)' }
          return (
            <span key={r.name} title={`${r.name}: ${known.label}`} className="inline-flex h-[1.625rem] items-center gap-1.5 rounded-full bg-muted px-2.5 text-xs font-medium">
              <span className="size-[7px] shrink-0 rounded-full" style={{ background: known.tone }} aria-hidden />
              {r.name}
              <span className="font-normal text-muted-foreground">{known.label}</span>
            </span>
          )
        })}
        {pr.state === 'OPEN' && (
          <button
            ref={trigger}
            type="button"
            aria-expanded={state.open}
            aria-controls="request-review"
            onClick={() => set({ open: !state.open, line: null })}
            className="h-[1.625rem] rounded-full bg-muted px-2.5 text-xs font-semibold hover:bg-accent"
          >
            Request a review…
          </button>
        )}
      </div>
      {line && (
        <span role="status" className="text-xs text-[var(--t-d)]">
          {line}
        </span>
      )}
    </div>
  )
}
