import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown, ExternalLink, GitMerge, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { api, messageOf, type PrDetail } from '@/lib/api'
import { openLink } from '@/lib/links'
import { prKey, useBehind, useConnectors } from '@/lib/queries'
import { METHOD_LABEL, rememberedMethod, rememberMethod, updateOffer, type UpdateMethod } from '@/lib/updateBranch'
import { cn } from '@/lib/utils'
import type { usePr } from './usePr'

const WHAT_IT_DOES: Record<UpdateMethod, (base: string) => string> = {
  merge: (base) => `Merges ${base} into the branch: one merge commit, the history kept`,
  rebase: (base) => `Replays the branch's commits on ${base}: the host rewrites the branch`,
}

/** Shown on the Overview while the pull request lacks commits of its target branch: update it there, by merge or rebase */
export function UpdateBranch({ state, pr }: { state: ReturnType<typeof usePr>; pr: PrDetail }) {
  const { id } = state
  const queryClient = useQueryClient()
  const open = pr.state === 'OPEN'
  const behind = useBehind(id, pr.headSha, open)
  const login = useConnectors().data?.find((c) => c.id === pr.connector)?.login ?? null
  const [remembered, setRemembered] = useState(() => rememberedMethod(pr.connector, pr.repo))
  const [menu, setMenu] = useState(false)
  // The head at which the host took an update it hadn't done when last asked: done once the head moves
  const [pendingAt, setPendingAt] = useState<string | null>(null)
  const pending = pendingAt === pr.headSha
  const host = pr.url.includes('/merge_requests/') ? 'GitLab' : 'GitHub'

  const update = useMutation({
    mutationFn: (method: UpdateMethod) => api.prUpdateBranch(id, method, pr.headSha),
    onSuccess: (done) => {
      setPendingAt(done.headSha ? null : pr.headSha)
      const refresh = () => {
        for (const what of ['pr', 'files', 'behind']) void queryClient.invalidateQueries({ queryKey: [what, ...prKey(id)] })
      }
      refresh()
      // Still at it: asked again a little later
      if (!done.headSha) setTimeout(refresh, 10_000)
    },
  })

  const busy = state.fix.data ? 'A fix is going or waiting on this pull request: push or discard it first' : state.busy ? 'An agent is working on this pull request' : null
  const offer = behind.data ? updateOffer({ behind: behind.data, headSha: pr.headSha, open, author: pr.author, login, remembered, busy }) : null
  if (!offer) return null

  const run = (method: UpdateMethod) => {
    setMenu(false)
    rememberMethod(pr.connector, pr.repo, method)
    setRemembered(method)
    update.mutate(method)
  }
  const working = update.isPending
  const off = working ? 'Updating the branch' : pending ? `${host} is updating the branch` : offer.off

  return (
    <section aria-label="Target branch" className="flex flex-col gap-2 rounded-[12px] bg-muted px-3 py-2 text-[0.8125rem]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {offer.conflicts ? (
          <TriangleAlert className="size-4 shrink-0 text-[var(--t-w)]" aria-hidden />
        ) : (
          <GitMerge className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        )}
        <span className="min-w-0 flex-1">
          <span className="font-semibold">{offer.label}</span>
          {offer.conflicts ? (
            <span className="text-muted-foreground"> · conflicts with it</span>
          ) : pending ? (
            <span className="text-muted-foreground"> · {host} is updating the branch: it shows here once done</span>
          ) : (
            offer.warning && <span className="text-muted-foreground"> · {offer.warning}</span>
          )}
        </span>
        {offer.conflicts ? (
          <Button size="sm" variant="outline" onClick={() => openLink(host === 'GitHub' ? `${pr.url}/conflicts` : pr.url)}>
            <ExternalLink className="size-3.5" /> Resolve on {host}
          </Button>
        ) : (
          offer.chosen && (
            <Split
              label={working ? 'Updating…' : METHOD_LABEL[offer.chosen]}
              icon={working ? <Spinner /> : null}
              off={off}
              onRun={() => offer.chosen && run(offer.chosen)}
              menu={menu}
              setMenu={setMenu}
            >
              {offer.choices.map((c) => (
                <button
                  key={c.method}
                  type="button"
                  role="menuitemradio"
                  aria-checked={c.method === offer.chosen}
                  disabled={!!c.off}
                  title={c.off ?? undefined}
                  onClick={() => run(c.method)}
                  className="flex w-full items-start gap-2 rounded-[8px] px-2.5 py-2 text-left outline-none hover:bg-accent focus-visible:bg-accent disabled:opacity-50 disabled:hover:bg-transparent"
                >
                  <Check className={cn('mt-0.5 size-3.5 shrink-0', c.method !== offer.chosen && 'invisible')} aria-hidden />
                  <span className="flex flex-col gap-0.5">
                    <span className="text-[0.8125rem] font-medium">{METHOD_LABEL[c.method]}</span>
                    <span className="text-xs text-muted-foreground">{c.off ?? WHAT_IT_DOES[c.method](pr.baseRef)}</span>
                  </span>
                </button>
              ))}
            </Split>
          )
        )}
        {!offer.chosen && !offer.conflicts && <span className="text-xs text-muted-foreground">{offer.off}</span>}
      </div>
      {update.error && (
        <div role="alert" className="flex items-center gap-2 text-xs text-[var(--t-f)]">
          <span className="flex-1">Not updated. {messageOf(update.error)}</span>
          <Button size="xs" variant="ghost" onClick={() => update.reset()}>
            Close
          </Button>
        </div>
      )}
    </section>
  )
}

/** The button and its menu of ways: Escape or a click elsewhere closes it, and focus goes back to the button */
function Split({
  label,
  icon,
  off,
  onRun,
  menu,
  setMenu,
  children,
}: {
  label: string
  icon: React.ReactNode
  off: string | null
  onRun: () => void
  menu: boolean
  setMenu: (open: boolean) => void
  children: React.ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!menu) return
    const items = () => [...(box.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)') ?? [])]
    items()[0]?.focus()
    const close = (focus: boolean) => {
      setMenu(false)
      if (focus) toggle.current?.focus()
    }
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) close(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close(true)
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const list = items()
        const at = list.indexOf(document.activeElement as HTMLButtonElement)
        list[(at + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length]?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menu, setMenu])

  return (
    <div ref={box} className="relative flex shrink-0">
      <Button size="sm" variant="outline" className="rounded-r-none" disabled={!!off} title={off ?? undefined} onClick={onRun}>
        {icon}
        {label}
      </Button>
      <Button
        ref={toggle}
        size="sm"
        variant="outline"
        className="rounded-l-none border-l-0 px-1.5"
        disabled={!!off}
        aria-haspopup="menu"
        aria-expanded={menu}
        aria-label="How to update the branch"
        title="Merge or rebase"
        onClick={() => setMenu(!menu)}
      >
        <ChevronDown className="size-3.5" />
      </Button>
      {menu && (
        <div role="menu" aria-label="How to update the branch" className="pop absolute top-full right-0 z-20 mt-1 w-80 rounded-[12px] bg-popover p-1 shadow-float">
          {children}
        </div>
      )}
    </div>
  )
}
