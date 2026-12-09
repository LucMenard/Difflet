import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { api, messageOf, type PrDetail } from '@/lib/api'
import { changeRequest, changeTitle, defaultWhere, MAX_WORDS, type Where } from '@/lib/askChange'
import { keyOf } from '@/lib/drag'
import { prKey, useConnectors } from '@/lib/queries'
import { useApp, type ChangeSeed } from '@/lib/store'
import { cn } from '@/lib/utils'
import { useFixOffer } from './fixOffer'
import { prRef, type usePr } from './usePr'

type PrState = ReturnType<typeof usePr>

const chip = (on: boolean) =>
  cn('h-7 rounded-full px-2.5 text-xs font-medium', on ? 'bg-foreground text-card' : 'bg-card text-muted-foreground shadow-[inset_0_0_0_1px_var(--line)] hover:text-foreground')

/**
 * Ask for a change: in your words, an agent of Sprocket changes the pull request's checkout. On this computer, you
 * read the result and push it or discard it; on the pull request's branch, LeafDiff pushes it once the agent is done.
 * `again`: another change on top of the one waiting, whose agent is done.
 */
function Dialog({ state, pr, again, seed, close }: { state: PrState; pr: PrDetail; again: boolean; seed: ChangeSeed; close: () => void }) {
  const queryClient = useQueryClient()
  const offer = useFixOffer()
  const tab = useApp((s) => s.tab)
  const viewing = useApp((s) => s.viewingFile)
  const login = useConnectors().data?.find((c) => c.id === pr.connector)?.login ?? null
  const mine = defaultWhere(pr.author, login) === 'branch'
  const waiting = state.fix.data
  // Asked from a comment: its words are the request, yours to change
  const [words, setWords] = useState(() => (seed.words ?? '').slice(0, MAX_WORDS))
  // Another change goes where the first went
  const [where, setWhere] = useState<Where>(again && waiting ? (waiting.pushWhenDone ? 'branch' : 'local') : defaultWhere(pr.author, login))
  const [notMine, setNotMine] = useState(again && !!waiting?.pushWhenDone && !waiting.mine)

  const gone = state.dismissed.data
  const findings = useMemo(() => (state.findings.data ?? []).filter((f) => !gone || !(String(f.id) in gone)), [state.findings.data, gone])
  const threads = useMemo(() => pr.threads.filter((t) => !t.resolved), [pr.threads])
  const notes = useMemo(() => pr.conversation.filter((n) => n.kind !== 'event' && !n.bot && n.body.trim()), [pr.conversation])
  // Asked from a file: the agent keeps to it, unless you untick it
  const file = seed.file ?? (tab === 'files' ? viewing : null)
  const [ctx, setCtx] = useState({ diff: true, findings: true, conversation: true, file: !!seed.file })
  const flip = (k: keyof typeof ctx) => setCtx((c) => ({ ...c, [k]: !c[k] }))

  const start = useMutation({
    mutationFn: async () => {
      if (!offer) throw new Error('Sprocket offers no workflow that changes a pull request')
      const request = changeRequest(
        words,
        {
          diff: ctx.diff,
          findings: ctx.findings ? findings : [],
          threads: ctx.conversation ? threads : [],
          notes: ctx.conversation ? notes : [],
          files: ctx.file && file ? [file] : [],
        },
        pr.baseRef,
      )
      return api.fixStart({
        workflow: offer.workflow,
        pullRequest: prRef(pr),
        startedBy: login ?? 'someone',
        item: 'change',
        title: changeTitle(words),
        request,
        pushWhenDone: where === 'branch',
        notMine: where === 'branch' && !mine && notMine,
        again,
      })
    },
    onSuccess: () => {
      useApp.getState().setFixPushed(null)
      useApp.getState().setTab('overview')
      close()
    },
    onSettled: () =>
      Promise.all(['fix', 'fix-change', 'runs', 'local-statuses'].map((what) => queryClient.invalidateQueries({ queryKey: what === 'local-statuses' ? [what] : [what, ...prKey(pr)] }))),
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !start.isPending && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close, start.isPending])

  // Why it can't start: no workflow, or something else going on here (a fix waiting is fine for another change)
  const off = !offer ? 'Sprocket offers no workflow that changes a pull request: see Settings, Reviews.' : again ? undefined : start.isPending ? undefined : offer.off
  const needsYes = where === 'branch' && !mine && !notMine
  const host = pr.url.includes('/merge_requests/') ? 'GitLab' : 'GitHub'
  const places: { id: Where; label: string; help: string }[] = [
    { id: 'local', label: 'On this computer', help: 'In the checkout here. Nothing is pushed: you read the result, then push it or discard it.' },
    {
      id: 'branch',
      label: 'On the pull request branch',
      help: `LeafDiff pushes it to ${pr.headRef} as one commit once the agent is done, on any new commits of the branch. If they conflict, nothing is pushed.`,
    },
  ]
  const context: { key: keyof typeof ctx; label: string; shown: boolean }[] = [
    { key: 'diff', label: 'The diff', shown: true },
    { key: 'findings', label: `The ${findings.length} finding${findings.length === 1 ? '' : 's'}`, shown: findings.length > 0 },
    { key: 'conversation', label: 'The conversation', shown: threads.length + notes.length > 0 },
    { key: 'file', label: `Only ${file?.split('/').pop() ?? 'the file I am viewing'}`, shown: !!file },
  ]

  return createPortal(
    <div className="fade fixed inset-0 top-[var(--chrome)] z-40 flex items-start justify-center bg-scrim px-4 pt-16 pb-4" onMouseDown={(e) => e.target === e.currentTarget && !start.isPending && close()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="ask-change-title"
        className="pop flex max-h-full w-full max-w-[36rem] flex-col gap-4 overflow-y-auto rounded-[22px] bg-card p-6 shadow-float"
        onSubmit={(e) => {
          e.preventDefault()
          if (words.trim() && !off && !needsYes && !start.isPending) start.mutate()
        }}
      >
        <div className="flex flex-col gap-1">
          <h2 id="ask-change-title" className="text-lg font-semibold">
            {again ? 'Ask for another change' : 'Ask for a change'}
          </h2>
          <span className="text-[0.8125rem] text-muted-foreground">
            <span className="font-mono">
              {pr.repo}
              {host === 'GitLab' ? '!' : '#'}
              {pr.number}
            </span>{' '}
            · an agent of Sprocket changes the files of its checkout{again && ', on top of the change waiting'}
          </span>
        </div>
        <label className="flex flex-col gap-1.5">
          <span className="text-[0.8125rem] font-semibold">What should change?</span>
          <textarea
            autoFocus
            rows={4}
            value={words}
            maxLength={MAX_WORDS}
            readOnly={start.isPending}
            onChange={(e) => setWords(e.target.value)}
            placeholder="Describe the change in your own words…"
            className="resize-y rounded-[12px] border border-transparent bg-muted px-3 py-2.5 text-sm outline-none focus:border-ring"
          />
        </label>
        <div role="radiogroup" aria-label="Where the agent works" className="flex flex-col gap-1.5">
          <span className="text-[0.8125rem] font-semibold">Where the agent works</span>
          {places.map((p) => {
            const on = where === p.id
            const locked = again && !!waiting
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={locked && !on}
                onClick={() => setWhere(p.id)}
                className={cn(
                  'flex items-start gap-2.5 rounded-[12px] bg-muted px-3 py-2.5 text-left disabled:opacity-50',
                  on ? 'shadow-[inset_0_0_0_2px_var(--foreground)]' : 'shadow-[inset_0_0_0_1px_var(--line)]',
                )}
              >
                <span className={cn('mt-0.5 size-4 shrink-0 rounded-full', on ? 'border-[5px] border-foreground' : 'border-[1.5px] border-muted-foreground')} aria-hidden />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[0.8125rem] font-semibold">{p.label}</span>
                  <span className="text-xs text-muted-foreground">{p.help}</span>
                </span>
              </button>
            )
          })}
          {where === 'branch' && !mine && (
            <label className="flex items-start gap-2 rounded-[12px] bg-[color-mix(in_srgb,var(--t-w)_12%,transparent)] px-3 py-2.5 text-xs">
              <input type="checkbox" className="mt-0.5" checked={notMine} disabled={start.isPending || (again && !!waiting)} onChange={(e) => setNotMine(e.target.checked)} />
              <span>
                This pull request is {pr.author ?? 'someone else'}'s, not yours. Push the change to their branch anyway. If they push new commits meanwhile, LeafDiff doesn't put it on them: it
                waits here for you.
              </span>
            </label>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-[0.8125rem] font-semibold">Give it as context</span>
          <div role="group" aria-label="Context" className="flex flex-wrap gap-1.5">
            {context
              .filter((c) => c.shown)
              .map((c) => (
                <button key={c.key} type="button" aria-pressed={ctx[c.key]} onClick={() => flip(c.key)} className={chip(ctx[c.key])} title={c.key === 'file' ? (file ?? undefined) : undefined}>
                  {c.label}
                </button>
              ))}
          </div>
          {ctx.file && file && <span className="text-xs text-muted-foreground">The agent only edits {file}.</span>}
          {seed.words !== undefined && (
            <span className="text-xs text-muted-foreground">
              The request is {seed.from ? `${seed.from}'s` : 'the'} comment{(seed.words ?? '').length > MAX_WORDS && `, cut to ${MAX_WORDS} characters`}: change it as you like.
            </span>
          )}
        </div>
        {(start.error || off) && (
          <p role="alert" className="text-xs text-[var(--sev-high)]">
            {start.error ? messageOf(start.error) : off}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" disabled={start.isPending} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={!words.trim() || !!off || needsYes || start.isPending}>
            {start.isPending && <Spinner />} Start the workflow
          </Button>
        </div>
      </form>
    </div>,
    document.body,
  )
}

/** The dialog, when it is open on this pull request */
export function AskChange({ state, pr }: { state: PrState; pr: PrDetail }) {
  const asking = useApp((s) => s.askingChange)
  const askChange = useApp((s) => s.askChange)
  if (!asking || asking.key !== keyOf(pr)) return null
  const { key, again, ...seed } = asking
  return <Dialog key={`${key}:${again}:${seed.file ?? ''}:${seed.words ?? ''}`} state={state} pr={pr} again={again} seed={seed} close={() => askChange(null)} />
}

/** The button that opens it: only with Sprocket, on an open pull request of the repository itself */
export function AskChangeButton({ pr }: { pr: PrDetail }) {
  const offer = useFixOffer()
  const askChange = useApp((s) => s.askChange)
  if (!offer || pr.state !== 'OPEN' || pr.crossRepository) return null
  return (
    <Button variant="outline" disabled={!!offer.off} title={offer.off ?? 'An agent changes the code as you describe, here or on the branch'} onClick={() => askChange(pr)}>
      Ask for a change…
    </Button>
  )
}
