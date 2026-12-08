import { useMutation } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api, messageOf } from '@/lib/api'
import { useConnectors } from '@/lib/queries'
import { useBook, useReviewerBooks } from '@/lib/reviewerBook'
import { addGroup, addPerson, MAX_FAVOURITES, MAX_GROUPS, removeGroup, removePerson, renameGroup, toggleFavourite, toggleMember, type Person } from '@/lib/reviewers'
import { cn } from '@/lib/utils'

const chip = (on: boolean) =>
  cn('h-7 rounded-full px-2.5 text-xs font-medium', on ? 'bg-foreground text-card' : 'bg-card text-muted-foreground shadow-[inset_0_0_0_1px_var(--line)] hover:text-foreground')

/** A setting whose choice is a row of names under it */
function Block({ label, hint, children, aside }: { label: ReactNode; hint: string; children?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 rounded-[12px] bg-muted px-3 py-2.5">
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="text-[0.8125rem] font-semibold">{label}</span>
          <span className="text-xs text-muted-foreground">{hint}</span>
        </div>
        {aside}
      </div>
      {children}
    </div>
  )
}

const shown = (p: Person) => p.name ?? p.login

function AddPerson({ connector, host }: { connector: string; host: string }) {
  const change = useReviewerBooks((s) => s.change)
  const [query, setQuery] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const add = (person: Person) => {
    let why: string | null = null
    change(connector, (book) => {
      const next = addPerson(book, person)
      if (typeof next === 'string') {
        why = next
        return book
      }
      return next
    })
    setProblem(why)
    if (!why) {
      setQuery('')
      find.reset()
    }
  }
  const find = useMutation({
    mutationFn: (q: string) => api.peopleFind(connector, q),
    onSuccess: (found, q) => {
      const typed = q.trim().replace(/^@/, '').toLowerCase()
      const exact = found.find((p) => p.login.toLowerCase() === typed)
      if (exact) add(exact)
      else setProblem(found.length ? null : `No one on ${host} goes by “${q.trim()}”`)
    },
  })
  const offered = find.data && !find.data.some((p) => p.login.toLowerCase() === query.trim().replace(/^@/, '').toLowerCase()) ? find.data : []
  return (
    <Block label="Add a person" hint={`${host} username or name. They become a favourite and can join groups.`}>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          setProblem(null)
          if (query.trim()) find.mutate(query)
        }}
      >
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Username or name…" aria-label="Username or name" className="max-w-xs bg-card" />
        <Button type="submit" variant="outline" disabled={!query.trim() || find.isPending}>
          {find.isPending && <Spinner />} Add
        </Button>
      </form>
      {offered.length > 0 && (
        <div role="group" aria-label="People found" className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Did you mean</span>
          {offered.map((p) => (
            <button key={p.login} type="button" onClick={() => add(p)} className={chip(false)}>
              {p.name ? `${p.name} · ${p.login}` : p.login}
            </button>
          ))}
        </div>
      )}
      {(problem || find.error) && <span className="text-xs text-[var(--t-f)]">{problem ?? `Not found. ${messageOf(find.error)}`}</span>}
    </Block>
  )
}

function Book({ connector, host }: { connector: string; host: string }) {
  const book = useBook(connector)
  const change = useReviewerBooks((s) => s.change)
  const on = (fn: Parameters<typeof change>[1]) => change(connector, fn)
  const favourite = (login: string) => book.favourites.some((l) => l.toLowerCase() === login.toLowerCase())
  return (
    <>
      <AddPerson connector={connector} host={host} />
      <Block label="Favourite people" hint={`Shown first in the picker, ${MAX_FAVOURITES} at most. Click a name to make them one or not`}>
        {book.people.length === 0 ? (
          <span className="text-xs text-muted-foreground">No one added yet.</span>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {book.people.map((p) => (
              <span key={p.login} className="inline-flex items-center">
                <button type="button" aria-pressed={favourite(p.login)} title={p.login} onClick={() => on((b) => toggleFavourite(b, p.login))} className={cn(chip(favourite(p.login)), 'rounded-r-none pr-1.5')}>
                  {shown(p)}
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${shown(p)}`}
                  title={`Remove ${shown(p)} from favourites and groups`}
                  onClick={() => on((b) => removePerson(b, p.login))}
                  className={cn(chip(favourite(p.login)), 'rounded-l-none pr-2 pl-1')}
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </Block>
      {book.groups.map((g) => (
        <Block
          key={g.id}
          label={
            <input
              value={g.name}
              onChange={(e) => on((b) => renameGroup(b, g.id, e.target.value))}
              aria-label="Group name"
              placeholder="Group name"
              className="-ml-1 w-full max-w-xs rounded-[6px] bg-transparent px-1 font-semibold outline-none hover:bg-card focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-ring"
            />
          }
          hint={`${g.members.length} ${g.members.length === 1 ? 'person' : 'people'} · click a name to add or remove`}
          aside={
            <Button size="xs" variant="ghost" onClick={() => on((b) => removeGroup(b, g.id))}>
              Remove group
            </Button>
          }
        >
          {book.people.length === 0 ? (
            <span className="text-xs text-muted-foreground">Add people first.</span>
          ) : (
            <div role="group" aria-label={`People in ${g.name || 'this group'}`} className="flex flex-wrap gap-1.5">
              {book.people.map((p) => {
                const member = g.members.some((l) => l.toLowerCase() === p.login.toLowerCase())
                return (
                  <button key={p.login} type="button" aria-pressed={member} title={p.login} onClick={() => on((b) => toggleMember(b, g.id, p.login))} className={chip(member)}>
                    {shown(p)}
                  </button>
                )
              })}
            </div>
          )}
        </Block>
      ))}
      <Block
        label="New group"
        hint="For a team, a component, or an on-call rota"
        aside={
          <Button variant="outline" disabled={book.groups.length >= MAX_GROUPS} onClick={() => on((b) => addGroup(b, crypto.randomUUID()))}>
            Add a group
          </Button>
        }
      />
    </>
  )
}

/** Settings › Reviewers: the people and groups offered when you request a review, per account */
export function ReviewersSettings() {
  const connectors = useConnectors()
  const list = connectors.data ?? []
  const [chosen, setChosen] = useState<string | null>(null)
  const connector = list.find((c) => c.id === chosen) ?? list[0]
  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-[0.8125rem] leading-[1.55] text-muted-foreground">
        People and groups offered when you request a review. Picking a group requests every person in it. Kept on this computer, for each account.
      </p>
      {list.length > 1 && (
        <select
          aria-label="Account"
          value={connector?.id ?? ''}
          onChange={(e) => setChosen(e.target.value)}
          className="h-8 max-w-xs rounded-[10px] border border-transparent bg-muted px-2 text-sm"
        >
          {list.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {c.login}
            </option>
          ))}
        </select>
      )}
      {connector ? (
        <Book key={connector.id} connector={connector.id} host={connector.kind === 'gitlab' ? 'GitLab' : 'GitHub'} />
      ) : (
        <p className="text-sm text-muted-foreground">Add a connector in Accounts first.</p>
      )}
    </div>
  )
}
