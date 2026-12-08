import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type PendingApproval, type PrId } from '@/lib/api'
import { prFromKey, titleOf, waiting, whatItRuns } from '@/lib/approvals'
import { useApprovals, useConnectors, useSprocketReady } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'

/** A decision is held this long before it reaches the agent, so a slip of the finger can be taken back */
const UNDO_SECONDS = 8

/** One agent's ask. `onOpen` makes its pull request a link; without it (on the pull request itself) there is none. */
export function RequestCard({ a, onOpen }: { a: PendingApproval; onOpen?: (a: PendingApproval) => void }) {
  const queryClient = useQueryClient()
  const connectors = useConnectors().data ?? []
  const pr = prFromKey(a.prKey, connectors)
  const login = connectors.find((c) => c.id === pr?.connector)?.login ?? 'someone'
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['approvals'] })
  const decide = useMutation({ mutationFn: (allow: boolean) => api.decideApproval(a.id, allow, login, UNDO_SECONDS), onSettled: refresh })
  const undo = useMutation({ mutationFn: () => api.undoApproval(a.id, login), onSettled: refresh })
  const error = decide.error ?? undo.error
  const held = a.held

  return (
    <li
      className={cn('flex flex-col gap-2.5 rounded-[14px] px-3.5 py-3', held ? 'bg-muted' : 'bg-t-w-bg shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--t-w)_40%,transparent)]')}
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden
          className="flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-card text-xs font-semibold text-muted-foreground shadow-[inset_0_0_0_1px_var(--line)]"
        >
          {titleOf(a)[0]}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="text-[0.8125rem] font-semibold">{titleOf(a)}</span>
          {onOpen ? (
            <button
              type="button"
              disabled={!pr}
              onClick={() => onOpen(a)}
              className="self-start font-mono text-xs text-[var(--t-r)] underline underline-offset-[3px] disabled:no-underline"
            >
              {a.prKey} · run #{a.runNumber}
            </button>
          ) : (
            <span className="font-mono text-xs text-muted-foreground">Sprocket run #{a.runNumber}</span>
          )}
          <span className="break-words rounded-lg bg-foreground/[0.07] px-2.5 py-1.5 font-mono text-xs [overflow-wrap:anywhere]">{whatItRuns(a)}</span>
          <span className="text-xs text-muted-foreground">{a.workflowName}: nothing runs until you answer. On a pull request, an answer is never remembered.</span>
        </div>
      </div>
      {held ? (
        <div className="flex items-center gap-2 pl-[2.375rem] text-[0.8125rem]">
          <span className={cn('min-w-0 flex-1 font-semibold', held.decision === 'reject' ? 'text-t-f' : 'text-t-d')}>
            {held.decision === 'approve' ? 'Allowed once. Sending it on…' : 'Denied. Telling the agent…'}
          </span>
          <button
            type="button"
            disabled={undo.isPending}
            onClick={() => undo.mutate()}
            className="h-8 rounded-[9px] px-3 text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:bg-accent"
          >
            Undo
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5 pl-[2.375rem]">
          <button
            type="button"
            disabled={decide.isPending}
            onClick={() => decide.mutate(true)}
            className="h-8 rounded-[9px] bg-primary px-3 text-[0.8125rem] font-semibold whitespace-nowrap text-primary-foreground disabled:opacity-60"
          >
            Allow once
          </button>
          <button
            type="button"
            disabled={decide.isPending}
            onClick={() => decide.mutate(false)}
            className="h-8 rounded-[9px] px-3 text-[0.8125rem] font-medium whitespace-nowrap text-t-f transition-colors hover:bg-accent disabled:opacity-60"
          >
            Deny
          </button>
        </div>
      )}
      {error && <span role="alert" className="pl-[2.375rem] text-xs text-t-f">{error.message}</span>}
    </li>
  )
}

/** What agents wait on you for on this pull request, at the top of its Overview: the run is paused until you answer. */
export function PrRequests({ id }: { id: PrId }) {
  const connectors = useConnectors().data ?? []
  const mine = (useApprovals().data ?? []).filter((a) => {
    const pr = prFromKey(a.prKey, connectors)
    return pr && pr.connector === id.connector && pr.number === id.number && pr.repo.toLowerCase() === id.repo.toLowerCase()
  })
  if (mine.length === 0) return null
  return (
    <section aria-label="Agent requests" className="flex flex-col gap-2">
      <h2 className="text-[0.8125rem] font-semibold">{waiting(mine).length > 0 ? 'An agent is paused until you answer' : 'Answered'}</h2>
      <ul className="flex flex-col gap-2.5">
        {mine.map((a) => (
          <RequestCard key={a.id} a={a} />
        ))}
      </ul>
    </section>
  )
}

/**
 * "Requests" in the title bar: the agents on pull requests that wait for you, answered here without opening Sprocket
 * (V3F Permission and Requests boards). Nothing is shown without Sprocket.
 */
export function Requests() {
  const ready = useSprocketReady()
  const connectors = useConnectors().data ?? []
  const approvals = useApprovals().data ?? []
  const [open, setOpen] = useState(false)
  const pick = useApp((s) => s.pick)
  const count = waiting(approvals).length

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (!ready) return null

  const openPr = (a: PendingApproval) => {
    const pr = prFromKey(a.prKey, connectors)
    if (!pr) return
    pick(pr)
    setOpen(false)
  }

  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-label={count > 0 ? `Agent requests: ${count} waiting` : 'Agent requests'}
        title="Agent requests"
        onClick={() => setOpen(!open)}
        className={cn(
          'flex h-10 items-center gap-2 rounded-[12px] px-3 text-[0.8125rem] font-medium transition-colors hover:bg-accent',
          open || count > 0 ? 'text-foreground' : 'text-muted-foreground',
        )}
      >
        <ShieldCheck className="size-[1.0625rem]" aria-hidden />
        Requests
        {count > 0 && <span className="rounded-full bg-t-w px-1.5 text-xs font-semibold text-background">{count}</span>}
      </button>
      {open && (
        <>
          <button type="button" aria-label="Close agent requests" onClick={() => setOpen(false)} className="fixed inset-0 z-30 cursor-default" />
          <div
            role="dialog"
            aria-label="Agent requests"
            className="pop fixed top-[5rem] right-3.5 z-40 flex max-h-[calc(100vh-100px)] w-[27.5rem] max-w-[calc(100%-28px)] flex-col gap-2.5 overflow-y-auto rounded-[20px] bg-card p-4 shadow-[var(--shadow),0_0_0_1px_var(--line)]"
          >
            <div className="flex flex-col gap-0.5 px-0.5 pb-1">
              <h2 className="text-base font-semibold">Agent requests</h2>
              <span className="text-xs text-muted-foreground">
                {count > 0 ? `${count} waiting for you on your pull requests` : 'Agents on your pull requests ask here before they do more.'}
              </span>
            </div>
            {approvals.length === 0 ? (
              <span className="px-1 py-4 text-[0.8125rem] text-muted-foreground">No agent is waiting on you.</span>
            ) : (
              <ul className="flex flex-col gap-2.5">
                {approvals.map((a) => (
                  <RequestCard key={a.id} a={a} onOpen={openPr} />
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </>
  )
}
