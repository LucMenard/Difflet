// The people to ask for a review of a pull request: shown while it is dragged over Request a review, or opened by
// a command, and sent on its host at once.
import { useQueryClient } from '@tanstack/react-query'
import { Search, X } from 'lucide-react'
import { useEffect, useState, type DragEvent } from 'react'
import { api, messageOf, type PrId } from '@/lib/api'
import { keyOf } from '@/lib/drag'
import { initials } from '@/lib/conversation'
import { prKey, usePrDetail, useRepoPeople } from '@/lib/queries'
import { useBook } from '@/lib/reviewerBook'
import { pickList, requestedLine, toAsk, type Person } from '@/lib/reviewers'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'

/** A card that has just appeared where the pointer rests isn't a drop: dragover fires without a move */
const ARMED_AFTER_MS = 350

/** The same colour for the same person, every time */
function hue(login: string): number {
  let h = 0
  for (let i = 0; i < login.length; i++) h = (h * 31 + login.charCodeAt(i)) % 360
  return h
}

function Face({ login, size, ring }: { login: string; size: number; ring?: boolean }) {
  return (
    <span
      aria-hidden
      className="flex shrink-0 items-center justify-center rounded-full font-bold text-white"
      style={{
        width: `${size / 16}rem`,
        height: `${size / 16}rem`,
        fontSize: `${(size * 0.36) / 16}rem`,
        background: `hsl(${hue(login)} 32% 40%)`,
        boxShadow: ring ? '0 0 0 2px var(--muted)' : undefined,
      }}
    >
      {initials(login)}
    </span>
  )
}

/** One place to drop on, or to click: a group or a person */
function Choice({
  id,
  over,
  setOver,
  armed,
  done,
  wide,
  onPick,
  children,
}: {
  id: string
  over: string | null
  setOver: (id: string | null) => void
  armed: () => boolean
  done?: boolean
  wide?: boolean
  onPick: () => void
  children: React.ReactNode
}) {
  const on = over === id
  return (
    <button
      type="button"
      onClick={onPick}
      onDragOver={(e: DragEvent) => {
        if (!armed()) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        if (!on) setOver(id)
      }}
      onDragLeave={() => on && setOver(null)}
      onDrop={(e) => {
        e.preventDefault()
        onPick()
      }}
      className={cn('flex flex-col items-center gap-2 rounded-[14px] px-2.5 pt-[1.125rem] pb-3.5 transition-[background,box-shadow,transform] duration-200', wide ? 'w-[11.75rem]' : 'w-[9.5rem]', done && 'opacity-55')}
      style={{
        background: on ? 'color-mix(in srgb, var(--t-d) 14%, var(--muted))' : 'var(--muted)',
        boxShadow: on ? 'inset 0 0 0 2px var(--t-d)' : 'inset 0 0 0 1px var(--line)',
        transform: on ? 'scale(1.04)' : 'none',
      }}
    >
      {children}
    </button>
  )
}

function Panel({ id, byDrag, at }: { id: PrId; byDrag: boolean; at: number }) {
  const queryClient = useQueryClient()
  const detail = usePrDetail(id)
  const pr = detail.data
  const book = useBook(id.connector)
  const people = useRepoPeople(id.connector, id.repo, true)
  const [find, setFind] = useState('')
  const [over, setOver] = useState<string | null>(null)
  const host = pr?.url.includes('/merge_requests/') ? 'GitLab' : 'GitHub'
  const author = pr?.author ?? null
  const asked = pr?.reviewers.filter((r) => r.state === 'REQUESTED').map((r) => r.name) ?? []
  const isAsked = (login: string) => asked.some((a) => a.toLowerCase() === login.toLowerCase())
  // Everyone who can be asked, the asked ones too: they show dimmed
  const list = pickList(book, people.data ?? null, author, [], '')
  const found = find.trim() ? pickList(book, people.data ?? null, author, [], find).others : []
  const close = () => {
    useApp.getState().openReviewers(null)
    useApp.getState().endDrag()
  }
  // Nothing to pick until who can be asked is known: the cards would move under the pointer, and the author or people
  // already asked could be sent
  const settled = !!pr && !people.isPending
  const shownAt = Math.max(at, detail.dataUpdatedAt, people.dataUpdatedAt)
  const armed = () => settled && Date.now() - shownAt > ARMED_AFTER_MS

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Sent from here, the panel closed: what the host did is said at the bottom of the window
  const ask = (logins: string[], who: string) => {
    close()
    const say = useApp.getState().say
    const to = toAsk(logins, author, asked)
    const ref = `${id.repo}${host === 'GitLab' ? '!' : '#'}${id.number}`
    if (to.length === 0) {
      say(logins.length === 0 ? `No one in ${who} can review ${ref}.` : `${who} ${logins.length === 1 ? 'is' : 'are all'} already asked to review ${ref}.`)
      return
    }
    api
      .requestReviewers(id, to)
      .then((nowAsked) => say(`${ref}: ${requestedLine(host, to, nowAsked) || `${host} added no one.`}`))
      .catch((e) => say(`The review of ${ref} wasn't requested: ${messageOf(e)}`))
      .finally(() => void queryClient.invalidateQueries({ queryKey: ['pr', ...prKey(id)] }))
  }
  const person = (p: Person) => {
    const done = isAsked(p.login)
    return (
      <Choice key={p.login} id={`p:${p.login}`} over={over} setOver={setOver} armed={armed} done={done} onPick={() => armed() && ask([p.login], p.name ?? p.login)}>
        <Face login={p.login} size={40} />
        <span className="text-center text-[0.8125rem] font-semibold [overflow-wrap:anywhere]">{p.name ?? p.login}</span>
        {done && <span className="text-xs text-muted-foreground">Already asked</span>}
      </Choice>
    )
  }
  const ref = `#${id.number}`
  return (
    <div
      role="dialog"
      aria-label={`Request a review of ${ref} from…`}
      className="fade absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 overflow-auto rounded-[22px] bg-[color-mix(in_srgb,var(--background)_93%,transparent)] p-10 backdrop-blur-[6px]"
    >
      <button type="button" onClick={close} aria-label="Close" className="absolute top-[1.125rem] right-[1.125rem] flex size-10 items-center justify-center rounded-[12px] text-muted-foreground hover:bg-accent">
        <X className="size-4" />
      </button>
      <h2 className="text-center text-[1.375rem] font-bold">Request a review of {ref} from…</h2>
      <span className="text-center text-[0.8125rem] text-muted-foreground">
        {byDrag ? 'Drop it on a group or a favourite. Release anywhere else to cancel.' : 'Pick a group or a favourite, or search for someone else'} · sent on {host} at once
      </span>
      {!settled && (
        <span className="mt-3.5 text-[0.8125rem] text-muted-foreground" role="status">
          {detail.error ? `The ${host === 'GitLab' ? 'merge' : 'pull'} request couldn't be read: ${messageOf(detail.error)}` : 'Reading who can review it…'}
        </span>
      )}
      {settled && list.groups.length > 0 && (
        <>
          <span className="mt-3.5 text-[0.6875rem] font-semibold tracking-wider text-muted-foreground uppercase">Groups</span>
          <div className="flex max-w-[56rem] flex-wrap justify-center gap-3">
            {list.groups.map(({ group, open }) => {
              const left = toAsk(open, author, asked)
              return (
                <Choice key={group.id} id={`g:${group.id}`} over={over} setOver={setOver} armed={armed} wide done={left.length === 0} onPick={() => armed() && ask(open, group.name)}>
                  <span className="flex h-10 items-center" aria-hidden>
                    {group.members.slice(0, 4).map((m, i) => (
                      <span key={m} className={cn(i > 0 && '-ml-2.5')}>
                        <Face login={m} size={34} ring />
                      </span>
                    ))}
                  </span>
                  <span className="text-center text-[0.8125rem] font-semibold [overflow-wrap:anywhere]">{group.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {open.length === 0 ? 'No one here can review it' : left.length === 0 ? 'All already asked' : `${left.length} ${left.length === 1 ? 'person' : 'people'} to ask`}
                  </span>
                </Choice>
              )
            })}
          </div>
        </>
      )}
      {settled && (
        <>
          <span className="mt-3.5 text-[0.6875rem] font-semibold tracking-wider text-muted-foreground uppercase">Favourites</span>
          {list.favourites.length > 0 ? (
            <div className="flex max-w-[56rem] flex-wrap justify-center gap-3">{list.favourites.map(person)}</div>
          ) : (
            <span className="text-[0.8125rem] text-muted-foreground">No favourites on this repository yet.</span>
          )}
        </>
      )}
      <label className="mt-[1.125rem] flex h-10 w-[23.75rem] max-w-full items-center gap-2.5 rounded-[12px] bg-card px-3.5 shadow-[inset_0_0_0_1px_var(--line)]">
        <Search className="size-[0.9375rem] text-muted-foreground" aria-hidden />
        <input
          type="text"
          value={find}
          onChange={(e) => setFind(e.target.value)}
          placeholder="Someone else…"
          aria-label="Search for someone else"
          className="min-w-0 flex-1 bg-transparent text-[0.8125rem] outline-none"
        />
      </label>
      {settled && find.trim() && (
        <div className="flex max-w-[56rem] flex-wrap justify-center gap-3">
          {found.slice(0, 12).map(person)}
          {found.length === 0 && <span className="text-[0.8125rem] text-muted-foreground">{people.isPending ? 'Reading who can review…' : 'Nobody on this repository matches.'}</span>}
        </div>
      )}
      <button type="button" onClick={() => useApp.getState().openSettings('reviewers')} className="mt-2.5 h-[1.875rem] rounded-[8px] px-2.5 text-xs text-muted-foreground hover:bg-accent">
        Edit groups and favourites…
      </button>
    </div>
  )
}

/** Over the window, while asked for */
export function ReviewersPanel() {
  const at = useApp((s) => s.reviewersFor)
  if (!at) return null
  return <Panel key={`${keyOf(at.id)}:${at.at}`} id={at.id} byDrag={at.byDrag} at={at.at} />
}

/** A line at the bottom of the window about something done away from where it shows; it goes by itself */
export function Notice() {
  const notice = useApp((s) => s.notice)
  const say = useApp((s) => s.say)
  useEffect(() => {
    if (!notice) return
    const t = window.setTimeout(() => say(null), 8000)
    return () => window.clearTimeout(t)
  }, [notice, say])
  if (!notice) return null
  return (
    <div role="status" className="pop absolute bottom-7 left-1/2 z-40 flex w-[23.75rem] max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-[16px] bg-foreground py-2.5 pr-2.5 pl-[1.125rem] text-[0.8125rem] font-medium text-background shadow-float">
      <span className="min-w-0 flex-1">{notice.text}</span>
      <button type="button" onClick={() => say(null)} className="h-8 rounded-[10px] px-3 font-semibold opacity-75 hover:opacity-100">
        Dismiss
      </button>
    </div>
  )
}
