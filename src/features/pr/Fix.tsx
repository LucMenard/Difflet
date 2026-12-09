import { useMutation, useQueryClient } from '@tanstack/react-query'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { useEffect, useRef, useState } from 'react'
import { Markdown } from '@/components/Markdown'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { api, inTauri, messageOf, type Fix, type FixChange, type PrDetail, type Run } from '@/lib/api'
import { keyOf } from '@/lib/drag'
import { isChange } from '@/lib/askChange'
import { commitMessageFor, patchKinds, type PatchLine } from '@/lib/fixing'
import { isActive, prKey, useFixChange, usePushedChange } from '@/lib/queries'
import { JOB_COLORS, lastOutput, stepsOf } from '@/lib/runs'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import type { FixOffer } from './fixOffer'
import { prRef, useLogin, type usePr } from './usePr'

type PrState = ReturnType<typeof usePr>

/** A fix was just asked here: its card comes into view when it shows, wherever on the page it was asked from */
let bringIntoView = false

/**
 * Asked before a fix starts, as it costs money and changes the checkout: what you may add, then Start. It starts once:
 * the button is off while it does, and the Rust side refuses a second fix on the same pull request.
 */
export function FixAsk({ offer, item, title, request, onDone }: { offer: FixOffer; item: string; title: string; request: (note: string) => string; onDone: () => void }) {
  const queryClient = useQueryClient()
  const openSettings = useApp((s) => s.openSettings)
  const setTab = useApp((s) => s.setTab)
  const [note, setNote] = useState('')
  const { pr } = offer
  // Whether the start in flight on this pull request is this form's: only then is the flag its to lower
  const mine = useRef(false)
  const start = useMutation({
    mutationFn: async () => {
      // One start at a time on a pull request, whichever card asks: the other forms are off meanwhile
      const app = useApp.getState()
      if (app.fixStarting === keyOf(pr)) throw new Error('A fix is starting on this pull request')
      app.setFixStarting(pr)
      mine.current = true
      // Who starts it, once the connectors are read (not "someone" right after launch)
      const connectors = await queryClient.fetchQuery({ queryKey: ['connectors'], queryFn: api.connectors, staleTime: Infinity })
      const login = connectors.find((c) => c.id === pr.connector)?.login ?? 'someone'
      return api.fixStart({ workflow: offer.workflow, pullRequest: prRef(pr), startedBy: login, item, title, request: request(note) })
    },
    onSuccess: () => {
      onDone()
      const app = useApp.getState()
      // Not when you have left for another pull request meanwhile
      if (!app.picked || keyOf(app.picked) !== keyOf(pr)) return
      app.setFixPushed(null)
      // Where the fix shows: in the Overview, above the agent's review
      bringIntoView = true
      setTab('overview')
    },
    onSettled: async () => {
      // The fix is read again before another start is let through
      await Promise.all([queryClient.invalidateQueries({ queryKey: ['fix', ...prKey(pr)] }), queryClient.invalidateQueries({ queryKey: ['runs', ...prKey(pr)] })])
      if (!mine.current) return
      mine.current = false
      useApp.getState().setFixStarting(null)
    },
  })
  const error = start.error ? messageOf(start.error) : null
  // Why it can't start, unless that is this very start
  const off = start.isPending ? undefined : offer.off
  return (
    <form
      className="flex flex-col gap-2 rounded-[12px] bg-card p-3 shadow-[inset_0_0_0_1px_var(--line)] font-sans"
      aria-label="Ask for a fix"
      onSubmit={(e) => {
        e.preventDefault()
        if (!start.isPending && !off) start.mutate()
      }}
    >
      <p className="text-xs text-muted-foreground">
        An agent of Sprocket changes the files of this pull request's checkout. It asks you in Sprocket before each change. You read the result here, and nothing is pushed until
        you say so.
      </p>
      <textarea
        autoFocus
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            if (!start.isPending) onDone()
          }
        }}
        rows={2}
        maxLength={2000}
        readOnly={start.isPending}
        placeholder="Anything to add for the agent? (optional)"
        aria-label="Anything to add for the agent"
        className="resize-y rounded-[10px] border border-transparent bg-background px-2.5 py-2 text-sm outline-none focus:border-ring"
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {(error ?? off) && (
          <span role="alert" className="mr-auto text-xs text-[var(--sev-high)]">
            {error ?? off}
          </span>
        )}
        {error?.includes('Settings') && (
          <Button type="button" size="xs" variant="outline" onClick={() => openSettings('repositories')}>
            Settings
          </Button>
        )}
        <Button type="button" size="xs" variant="ghost" disabled={start.isPending} onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="xs" disabled={start.isPending || !!off}>
          {start.isPending && <Spinner />} Start the fix
        </Button>
      </div>
    </form>
  )
}

const KIND_STYLES: Record<PatchLine, string> = {
  file: 'mt-2 border-t pt-2 font-semibold first:mt-0 first:border-t-0 first:pt-0',
  hunk: 'text-muted-foreground',
  meta: 'text-muted-foreground',
  add: 'bg-[var(--add-bg)] text-[var(--add-fg)]',
  del: 'bg-[var(--del-bg)] text-[var(--del-fg)]',
  ctx: '',
}

/** The agent's change as a diff, to read before it is pushed */
function Patch({ text }: { text: string }) {
  const kinds = patchKinds(text)
  return (
    <pre aria-label="The change" tabIndex={0} className="max-h-96 overflow-auto rounded-[10px] border border-transparent bg-background py-2 font-mono text-[length:var(--code-size)] leading-[var(--code-line)]">
      {text.split('\n').map((line, i) => (
        <div key={i} className={cn('min-w-max px-3', KIND_STYLES[kinds[i]])}>
          {line || ' '}
        </div>
      ))}
    </pre>
  )
}

const FILE_STATUS: Record<string, string> = { added: 'new', deleted: 'removed', modified: '' }

function Files({ change }: { change: FixChange }) {
  return (
    <ul aria-label="Files the fix changes" className="flex flex-col gap-0.5 text-xs">
      {change.files.map((f) => (
        <li key={f.path} className="flex items-center gap-2">
          <span className="min-w-0 truncate font-mono">{f.path}</span>
          {FILE_STATUS[f.status] && <span className="rounded bg-muted px-1.5 text-muted-foreground">{FILE_STATUS[f.status]}</span>}
          {f.additions === null ? (
            <span className="text-muted-foreground">not text</span>
          ) : (
            <span>
              <span className="text-[var(--add-fg)]">+{f.additions}</span> <span className="text-[var(--del-fg)]">−{f.deletions ?? 0}</span>
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}

/** The commit a change was pushed as, read from the checkout when asked: its files, then its diff */
function PushedDiff({ id, sha }: { id: PrState['id']; sha: string }) {
  const change = usePushedChange(id, sha, true)
  if (change.isPending) return <Spinner className="size-5" label="Reading the change" />
  if (change.error)
    return (
      <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-[var(--sev-high)]">
        {messageOf(change.error)}
        <Button size="xs" variant="outline" className="ml-auto" disabled={change.isFetching} onClick={() => void change.refetch()}>
          Retry
        </Button>
      </p>
    )
  if (change.data.files.length === 0) return <p className="text-sm text-muted-foreground">The commit changes nothing.</p>
  return (
    <div className="flex flex-col gap-2">
      <Files change={change.data} />
      <Patch text={change.data.patch} />
      {change.data.cut && <p className="text-xs text-muted-foreground">The change is long: its end isn't shown here.</p>}
    </div>
  )
}

/** The button that shows or hides the diff of a pushed change */
function DiffToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <Button size="sm" variant={open ? 'ghost' : 'outline'} aria-expanded={open} onClick={onToggle}>
      {open ? 'Hide the diff' : 'Review diff'}
    </Button>
  )
}

const STATES: Record<string, string> = {
  running: 'An agent is working',
  waiting: 'Needs you in Sprocket',
  passed: 'Done',
  failed: 'The agent failed',
  cancelled: 'Stopped',
  interrupted: 'Interrupted',
}

function FixCard({ state, pr, fix }: { state: PrState; pr: PrDetail; fix: Fix }) {
  const queryClient = useQueryClient()
  const login = useLogin(pr.connector)
  // Its run, among the pull request's; none when it never started, or when Sprocket no longer lists it
  const run: Run | undefined = fix.runId ? state.runs.data?.find((r) => r.id === fix.runId) : undefined
  // Whether it has ended isn't known while Sprocket's runs are being read, or couldn't be: no change is read then
  const reading = !!fix.runId && !run && state.runs.isPending
  const unread = !!fix.runId && !run && state.runs.isError
  const active = isActive(run)
  const ended = !active && !reading && !unread
  const change = useFixChange(state.id, ended, `${fix.at}:${run?.id ?? 'none'}:${run?.state ?? ''}`)
  // A change is committed under its own words, as when it is pushed by itself; a fix says what it fixes
  const [message, setMessage] = useState(() => (isChange(fix.item) ? fix.title.replace(/\s+/g, ' ').trim() || 'Change asked in LeafDiff' : commitMessageFor(fix.title)))
  // What you were asked to confirm; a push is confirmed for the change shown then, and no other
  const [asked, setConfirming] = useState<{ what: 'push'; mark: string } | { what: 'discard' } | null>(null)
  const confirming = asked?.what === 'push' && asked.mark !== change.data?.mark ? null : (asked?.what ?? null)
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!bringIntoView) return
    bringIntoView = false
    section.current?.scrollIntoView({ block: 'center' })
  }, [])

  const again = () => {
    for (const what of ['fix', 'fix-change', 'runs', 'pr', 'files']) void queryClient.invalidateQueries({ queryKey: [what, ...prKey(state.id)] })
  }
  const change_ = isChange(fix.item)
  // To push by itself, now that its agent is done: LeafDiff's look at the runs pushes it, or says why it didn't; asked
  // here every few seconds for a minute, then left to the app's own look
  const toPush = fix.pushWhenDone && ended && !!run && !fix.pushNote && !fix.pushedSha
  const [gaveUp, setGaveUp] = useState(false)
  // Only a run that passed is pushed: after a minute without an answer the change shows as it is, to read or discard
  const pushing = toPush && run?.state === 'passed' && !gaveUp
  useEffect(() => {
    if (!toPush || gaveUp) return
    let gone = false
    const look = () =>
      api
        .runsRefresh()
        .catch(() => false)
        .then(() => {
          if (!gone) again()
        })
    void look()
    const t = setInterval(look, 5000)
    const stop = setTimeout(() => setGaveUp(true), 60_000)
    return () => {
      gone = true
      clearInterval(t)
      clearTimeout(stop)
    }
    // `again` only invalidates queries
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toPush, gaveUp])
  const close = useMutation({ mutationFn: () => api.fixClose(state.id), onSettled: again })
  const push = useMutation({
    mutationFn: (mark: string) => api.fixPush(state.id, message, mark),
    onSuccess: (pushed) => useApp.getState().setFixPushed({ id: state.id, ...pushed }),
    onSettled: () => {
      setConfirming(null)
      again()
    },
  })
  const discard = useMutation({
    mutationFn: () => api.fixDiscard(state.id),
    onSettled: () => {
      setConfirming(null)
      again()
    },
  })
  const stop = useMutation({
    mutationFn: (r: Run) => api.cancelRun(r.id, login),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['runs', ...prKey(state.id)] }),
  })
  const working = push.isPending || discard.isPending
  const failure = run ? stepsOf(run).find((j) => j.error)?.error : null
  const said = run ? lastOutput(run) : null
  const data = change.data
  const empty = !!data && data.files.length === 0 && !data.committed
  // New commits on the branch since: the change goes on them when pushed, and is refused if it conflicts
  const moved = fix.baseSha.toLowerCase() !== pr.headSha.toLowerCase()
  // What can't be read whole here isn't pushed: what isn't shown isn't pushed
  const blocked =
    pr.state !== 'OPEN'
      ? 'This pull request is closed.'
      : data?.blocked
        ? `${data.blocked} LeafDiff doesn't push what it can't show: read it in the checkout and push it yourself, or discard it.`
        : null
  const error = push.error ?? discard.error ?? stop.error ?? close.error
  const [showDiff, setShowDiff] = useState(false)

  let body
  if (fix.pushedSha) {
    body = (
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-0 flex-1">
            Pushed as <span className="font-mono text-xs">{fix.pushedSha.slice(0, 7)}</span> to <span className="font-mono text-xs">{pr.headRef}</span> once the agent was done. Review
            its diff, or the pull request again, to check it.
          </span>
          <DiffToggle open={showDiff} onToggle={() => setShowDiff((v) => !v)} />
          <Button size="sm" variant="outline" disabled={close.isPending} onClick={() => close.mutate()}>
            Close
          </Button>
        </div>
        {showDiff && <PushedDiff id={state.id} sha={fix.pushedSha} />}
        {close.error && (
          <p role="alert" className="text-sm text-[var(--sev-high)]">
            {messageOf(close.error)}
          </p>
        )}
      </div>
    )
  } else if (pushing) {
    body = (
      <p className="flex items-center gap-2 px-4 py-3 text-sm">
        <Spinner className="size-4" /> The agent is done: pushing its change to <span className="font-mono text-xs">{pr.headRef}</span>…
      </p>
    )
  } else if (reading) {
    body = <Spinner className="m-4 size-6" />
  } else if (unread) {
    body = (
      <p role="alert" className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
        Sprocket's runs couldn't be read, so whether this fix has ended isn't known: {messageOf(state.runs.error)}
        <Button size="xs" variant="outline" className="ml-auto" onClick={() => void state.runs.refetch()}>
          Retry
        </Button>
      </p>
    )
  } else if (active && run) {
    body = (
      <div className="flex flex-col gap-3 px-4 py-3">
        <ol aria-label="Fix progress" className="flex flex-wrap items-center gap-1.5">
          {stepsOf(run).map((job) => (
            <li key={job.id} title={job.error ?? job.state} className="flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs">
              <span className={cn('size-2 rounded-full', job.state === 'running' && 'animate-pulse')} style={{ background: JOB_COLORS[job.state] ?? 'var(--muted-foreground)' }} />
              {job.stepId.replace(/_/g, ' ')}
            </li>
          ))}
        </ol>
        {run.approvals.length > 0 ? (
          <p className="rounded-[12px] bg-card px-3 py-2 text-sm">
            Waiting for you in Sprocket: {run.approvals[0].summary}{' '}
            <button type="button" className="text-[var(--action)] underline-offset-2 hover:underline" onClick={() => void api.showRun(run.id)}>
              Open in Sprocket
            </button>
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            On a pull request the agent asks in Sprocket before each change.{' '}
            {fix.pushWhenDone ? (
              <>
                LeafDiff pushes its change to <span className="font-mono">{pr.headRef}</span> as one commit once it is done.
              </>
            ) : (
              'Its change shows here when it has ended. Nothing is pushed until you say so.'
            )}
          </p>
        )}
      </div>
    )
  } else {
    body = (
      <div className="flex flex-col gap-3 px-4 py-3">
        {run && run.state !== 'passed' && (
          <p className="text-sm">
            {STATES[run.state] ?? run.state}
            {failure ? `: ${failure}` : '.'} {data && !empty && 'This is what it had changed.'}
          </p>
        )}
        {!run && <p className="text-sm text-muted-foreground">{fix.runId ? 'Sprocket no longer lists the run of this fix.' : "This fix didn't start."}</p>}
        {fix.pushNote && (
          <p role="alert" className="rounded-[12px] bg-card px-3 py-2 text-sm">
            Not pushed by itself: {fix.pushNote}
          </p>
        )}
        {moved && data && !empty && !blocked && (
          <p className="text-xs text-muted-foreground">The branch has new commits since this was asked: pushing puts the change on them, and pushes nothing if it conflicts.</p>
        )}
        {change.isPending && <Spinner className="size-5" label="Reading the change" />}
        {change.error && (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-[var(--sev-high)]">
            {messageOf(change.error)}
            <Button size="xs" variant="outline" className="ml-auto" disabled={change.isFetching} onClick={() => void change.refetch()}>
              Retry
            </Button>
          </p>
        )}
        {empty && <p className="text-sm text-muted-foreground">It changed nothing.</p>}
        {said && (
          <details open={empty}>
            <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">What the agent says (not checked: read the change itself)</summary>
            <Markdown text={said} className="pt-2 text-muted-foreground" />
          </details>
        )}
        {data && !empty && (
          <>
            <Files change={data} />
            <Patch text={data.patch} />
            {data.cut && <p className="text-xs text-muted-foreground">The change is long: its end isn't shown here.</p>}
            {data.committed && (
              <p className="text-xs text-muted-foreground">
                The agent made commits of its own, against its instructions. They aren't pushed as they are: what you see here goes as one commit of yours, with your message.
              </p>
            )}
            {blocked ? (
              <p className="rounded-[12px] bg-card px-3 py-2 text-xs text-muted-foreground">{blocked}</p>
            ) : (
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Commit message
                <textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  rows={2}
                  maxLength={2000}
                  readOnly={working}
                  className="resize-y rounded-[10px] border border-transparent bg-background px-2.5 py-2 font-sans text-sm text-foreground outline-none focus:border-ring"
                />
              </label>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="rounded-[12px] bg-card px-3 py-2 text-sm text-[var(--sev-high)]">
            {messageOf(error)}
          </p>
        )}
        {confirming === 'push' && data ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-sm">
              This commits the change as you and pushes it to <span className="font-mono text-xs">{pr.headRef}</span>, for everyone on the pull request.
            </span>
            {/* The button clicked is gone: the focus goes on, to the safe answer */}
            <Button autoFocus size="sm" variant="ghost" disabled={working} onClick={() => setConfirming(null)}>
              Cancel
            </Button>
            <Button size="sm" disabled={working} onClick={() => push.mutate(data.mark)}>
              {push.isPending && <Spinner />} Push now
            </Button>
          </div>
        ) : confirming === 'discard' ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-sm">This removes the agent's change from the checkout. It can't be brought back.</span>
            <Button autoFocus size="sm" variant="ghost" disabled={working} onClick={() => setConfirming(null)}>
              Cancel
            </Button>
            <Button size="sm" variant="destructive" disabled={working} onClick={() => discard.mutate()}>
              {discard.isPending && <Spinner />} Discard it
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap justify-end gap-2">
            {empty ? (
              // Nothing to lose: no need to ask twice
              <Button size="sm" variant="outline" disabled={working} onClick={() => discard.mutate()}>
                {discard.isPending && <Spinner />} Close
              </Button>
            ) : (
              <>
                {data?.folder && inTauri && (
                  <Button size="sm" variant="ghost" className="mr-auto" onClick={() => void revealItemInDir(data.folder)}>
                    Open the checkout
                  </Button>
                )}
                {change_ && (
                  <Button size="sm" variant="outline" disabled={working || pr.state !== 'OPEN'} onClick={() => useApp.getState().askChange(state.id, true)}>
                    Ask for another change
                  </Button>
                )}
                <Button size="sm" variant="ghost" disabled={working} onClick={() => setConfirming({ what: 'discard' })}>
                  Discard…
                </Button>
                <Button size="sm" disabled={working || !data || !!blocked || !message.trim()} onClick={() => data && setConfirming({ what: 'push', mark: data.mark })}>
                  Push to {pr.headRef}…
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <section ref={section} id="fix" aria-labelledby="fix-title" className="overflow-hidden rounded-[14px] bg-muted">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
        <h2 id="fix-title" className="text-sm font-semibold">
          {change_ ? 'Change' : 'Fix'}
        </h2>
        {change_ && !fix.pushedSha && (
          <span
            className="rounded-full px-2 py-px text-xs font-semibold"
            style={{
              color: active ? 'var(--t-r)' : fix.pushWhenDone && !fix.pushNote ? 'var(--t-r)' : 'var(--t-p)',
              background: `color-mix(in srgb, ${active || (fix.pushWhenDone && !fix.pushNote) ? 'var(--t-r)' : 'var(--t-p)'} 14%, transparent)`,
            }}
          >
            {active ? 'Running' : fix.pushWhenDone && !fix.pushNote ? 'Pushed when done' : 'Local only · not pushed'}
          </span>
        )}
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          · “{fix.title}”{run && ` · Sprocket run #${run.number} · ${fix.pushedSha ? 'Pushed' : pushing ? 'Pushing' : run.state === 'passed' ? (empty ? 'Changed nothing' : 'Ready to read') : (STATES[run.state] ?? run.state)}`}
          {run && run.costUsd > 0 && ` · $${run.costUsd.toFixed(2)}`}
        </span>
        {active && <Spinner className="size-3.5" label="Fixing" />}
        <div className="ml-auto flex gap-1">
          {run && active && (
            <Button size="xs" variant="ghost" disabled={stop.isPending} onClick={() => stop.mutate(run)}>
              Stop
            </Button>
          )}
          {run && (
            <Button size="xs" variant="ghost" onClick={() => void api.showRun(run.id)}>
              Open in Sprocket
            </Button>
          )}
        </div>
      </div>
      {body}
    </section>
  )
}

/** The fix going on or waiting on the pull request, and a word once it is pushed. Nothing when there is neither. */
export function FixSection({ state, pr }: { state: PrState; pr: PrDetail }) {
  const fix = state.fix.data
  const key = keyOf(state.id)
  const pushed = useApp((s) => (s.fixPushed?.key === key ? s.fixPushed : null))
  const setPushed = useApp((s) => s.setFixPushed)
  const [showDiff, setShowDiff] = useState<string | null>(null)
  if (fix) return <FixCard key={fix.at} state={state} pr={pr} fix={fix} />
  if (!pushed) return null
  const open = showDiff === pushed.sha
  return (
    <div role="status" className="flex flex-col gap-3 rounded-[14px] bg-muted px-4 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">
          Pushed <span className="font-mono text-xs">{pushed.sha.slice(0, 7)}</span> to <span className="font-mono text-xs">{pushed.branch}</span>. The pull request has a new commit: review it
          again to check the fix.
        </span>
        <DiffToggle open={open} onToggle={() => setShowDiff(open ? null : pushed.sha)} />
        <Button size="xs" variant="ghost" onClick={() => setPushed(null)}>
          Close
        </Button>
      </div>
      {open && <PushedDiff id={state.id} sha={pushed.sha} />}
    </div>
  )
}
