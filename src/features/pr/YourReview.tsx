import { useMutation, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { api, messageOf, type Draft, type PrDetail, type Sent, type Verdict } from '@/lib/api'
import { hunkOf, rowAt } from '@/lib/diff'
import { openLink } from '@/lib/links'
import { prKey, useConnectors, useDrafts } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { VERDICTS, verdictsFor } from '@/lib/verdicts'
import { linesText, showInDiff } from './places'
import type { usePr } from './usePr'

type PrState = ReturnType<typeof usePr>

/** The dialog that sends your review: the verdict, the summary, and which of your comments go with it */
function SubmitDialog({
  state,
  pr,
  verdict,
  verdicts,
  drafts,
  outside,
  summary,
  setSummary,
  gitlab,
  filesKnown,
  onSent,
}: {
  state: PrState
  pr: PrDetail
  verdict: Verdict
  verdicts: Verdict[]
  drafts: Draft[]
  /** The drafts whose line the diff no longer shows: they go in the review's text */
  outside: number[]
  summary: string
  setSummary: (text: string) => void
  gitlab: boolean
  /** Whether the files were read, or couldn't be (then every comment goes in the summary) */
  filesKnown: boolean
  onSent: (sent: Sent & { verdict: Verdict }) => void
}) {
  const { id } = state
  const openSubmit = useApp((s) => s.openSubmit)
  const queryClient = useQueryClient()
  // Every comment you drafted is ticked: they are yours. Untick one to keep it for later
  const [skipped, setSkipped] = useState<Set<number>>(new Set())
  const close = () => openSubmit(null)
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['drafts', ...prKey(id)] })

  const remove = useMutation({ mutationFn: (draftId: number) => api.draftRemove(id, draftId), onSettled: refresh })
  const submit = useMutation({
    mutationFn: () =>
      api.reviewSubmit(id, {
        headSha: pr.headSha,
        verdict,
        body: summary,
        outside,
        only: drafts.filter((d) => !skipped.has(d.id)).map((d) => d.id),
      }),
    onSuccess: (result) => {
      onSent({ ...result, verdict })
      close()
    },
    onSettled: () => {
      void refresh()
      void queryClient.invalidateQueries({ queryKey: ['pr', ...prKey(id)] })
    },
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !submit.isPending && !useApp.getState().paletteOpen && openSubmit(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openSubmit, submit.isPending])

  const sending = drafts.filter((d) => !skipped.has(d.id))
  const inText = sending.filter((d) => !d.path || outside.includes(d.id)).length
  const onLines = sending.length - inText
  // The files say which lines the diff still shows. Without a comment on a line there is nothing to wait for
  const waiting = !filesKnown && sending.some((d) => d.path && d.line)
  const empty = verdict !== 'approve' && !summary.trim() && sending.length === 0
  const needsText = verdict === 'requestChanges' && !summary.trim() && inText === 0
  const blocked = waiting || empty || needsText

  // In the body, as the window's other dialogs: the pane's entry animation would otherwise hold it in the pane
  return createPortal(
    <div className="fade fixed inset-0 top-[var(--chrome)] z-40 flex items-start justify-center bg-scrim px-4 pt-16 pb-4" onMouseDown={(e) => e.target === e.currentTarget && !submit.isPending && close()}>
      <div role="dialog" aria-modal="true" aria-labelledby="submit-title" className="pop flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-[22px] bg-card shadow-float">
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <h2 id="submit-title" className="text-sm font-semibold">
            Submit review
          </h2>
          <span className="truncate font-mono text-xs text-muted-foreground">
            {pr.repo}
            {gitlab ? '!' : '#'}
            {pr.number}
          </span>
          <Button className="ml-auto" variant="ghost" size="icon-sm" aria-label="Close" disabled={submit.isPending} onClick={close}>
            <X className="size-4" />
          </Button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
          <div role="radiogroup" aria-label="Verdict" className="flex self-start rounded-md bg-muted p-0.5">
            {verdicts.map((v) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={verdict === v}
                disabled={submit.isPending}
                onClick={() => openSubmit(v)}
                className={cn('rounded px-3 py-1 text-sm font-medium text-muted-foreground', verdict === v && 'bg-background text-foreground shadow-sm')}
              >
                {VERDICTS[v]}
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="submit-summary" className="text-xs font-medium text-muted-foreground">
              Summary
            </label>
            <textarea
              id="submit-summary"
              autoFocus
              rows={4}
              value={summary}
              readOnly={submit.isPending}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="What you think overall"
              className="resize-y rounded-[10px] border border-transparent bg-background px-2.5 py-2 text-sm outline-none focus:border-ring"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Your comments</span>
            {drafts.length === 0 ? (
              <p className="text-sm text-muted-foreground">None drafted. Click a line in Files to comment on it.</p>
            ) : (
              <ul className="overflow-hidden rounded-[12px] bg-muted">
                {drafts.map((d) => {
                  const loose = !d.path || outside.includes(d.id)
                  return (
                    <li key={d.id} className="flex items-start gap-2.5 border-b px-3 py-2 last:border-b-0">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={!skipped.has(d.id)}
                        disabled={submit.isPending}
                        aria-label={`Send the comment${d.path ? ` on ${d.path} ${linesText(d)}` : ''}`}
                        onChange={(e) =>
                          setSkipped((s) => {
                            const next = new Set(s)
                            if (e.target.checked) next.delete(d.id)
                            else next.add(d.id)
                            return next
                          })
                        }
                      />
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          {d.path && d.line ? (
                            <button
                              type="button"
                              className="truncate font-mono underline-offset-2 hover:underline"
                              onClick={() => {
                                close()
                                showInDiff(d.path!, d.line, d.side)
                              }}
                            >
                              {d.path} · {linesText(d)}
                            </button>
                          ) : (
                            <span>On the whole pull request</span>
                          )}
                          {loose && d.path && <span className="rounded bg-muted px-1.5">can't be placed in the diff: goes in the summary</span>}
                        </span>
                        <span className="line-clamp-3 text-sm whitespace-pre-wrap">{d.body}</span>
                      </div>
                      <Button size="xs" variant="ghost" disabled={submit.isPending || remove.isPending} onClick={() => remove.mutate(d.id)}>
                        Delete
                      </Button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          {(submit.error || remove.error) && <p className="text-sm text-[var(--sev-high)]">{messageOf(submit.error ?? remove.error)}</p>}
        </div>
        <div className="flex items-center gap-2 border-t px-4 py-3">
          <span className="min-w-0 flex-1 text-xs text-muted-foreground">
            {waiting
              ? 'Waiting for the files, to place the comments on their lines.'
              : needsText
                ? 'Say what should change in the summary.'
                : empty
                  ? 'Write a summary or draft a comment first.'
                  : `${onLines} comment${onLines === 1 ? '' : 's'} on lines${gitlab && onLines > 0 ? ', each as a discussion' : ''}${inText > 0 ? `, ${inText} in the summary` : ''}. Everyone on the pull request will see it.`}
          </span>
          <Button variant="ghost" size="sm" disabled={submit.isPending} onClick={close}>
            Cancel
          </Button>
          <Button size="sm" disabled={blocked || submit.isPending} onClick={() => submit.mutate()}>
            {submit.isPending && <Spinner />} {VERDICTS[verdict]}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** Your review: how many comments are ready, and the buttons that open the dialog to send them */
export function YourReview({ state, pr }: { state: PrState; pr: PrDetail }) {
  const { id, diffs } = state
  const drafts = useDrafts(id)
  const connectors = useConnectors()
  const submitting = useApp((s) => s.submitting)
  const openSubmit = useApp((s) => s.openSubmit)
  // The summary outlives the dialog: closing it, or a send that stopped halfway, doesn't lose what you wrote
  const [summary, setSummary] = useState('')
  const [sent, setSent] = useState<(Sent & { verdict: Verdict }) | null>(null)
  const gitlab = connectors.data?.find((c) => c.id === id.connector)?.kind === 'gitlab'
  const list = drafts.data ?? []
  // A draft goes on its line when the diff still shows it, and its range's first line in the same hunk. Otherwise it
  // goes in the summary, with its place written out: a comment the host can't place fails the whole review. When the
  // files couldn't be read, none can be placed.
  const filesFailed = !state.files.data && !!state.files.error
  const filesKnown = !!state.files.data || filesFailed
  const placed = (d: Draft) => {
    const rows = diffs.get(d.path ?? '') ?? []
    const end = rowAt(rows, d.side, d.line ?? 0)
    if (end < 0) return false
    if (!d.startLine) return true
    const start = rowAt(rows, d.startSide ?? d.side, d.startLine)
    return start >= 0 && start < end && hunkOf(rows, start) === hunkOf(rows, end)
  }
  const outside = filesKnown ? list.filter((d) => d.path && d.line && (filesFailed || !placed(d))).map((d) => d.id) : []
  const open = pr.state === 'OPEN'
  const verdicts = verdictsFor(gitlab)
  // Never on a closed pull request, however the dialog was asked for
  const verdict = open && submitting && verdicts.includes(submitting) ? submitting : null
  // A dialog that can't open is forgotten, not kept for later: it must not appear on its own if things change
  const refused = !!submitting && !verdict
  useEffect(() => {
    if (refused) openSubmit(null)
  }, [refused, openSubmit])

  return (
    <section aria-labelledby="your-review" className="flex flex-wrap items-center gap-2 py-3.5">
      <h2 id="your-review" className="pl-1.5 text-[0.8125rem] font-semibold">
        Your review
      </h2>
      <span className="text-sm text-muted-foreground">
        · {list.length} comment{list.length === 1 ? '' : 's'} ready
      </span>
      {sent && (
        <span className={cn('min-w-0 flex-1 text-xs', sent.failed ? 'text-[var(--sev-high)]' : 'text-muted-foreground')}>
          {sent.failed ? (
            <>
              Partly sent: {sent.comments} comment{sent.comments === 1 ? '' : 's'}
              {sent.verdictSent && sent.verdict === 'approve' ? ', the approval' : ''}
              {sent.textSent ? ', the summary' : ''}. {sent.failed} Send again to send the rest.
            </>
          ) : (
            <>
              Sent as {VERDICTS[sent.verdict]}
              {sent.comments ? ` with ${sent.comments} comment${sent.comments > 1 ? 's' : ''}` : ''}.{' '}
              {sent.url && (
                <button type="button" className="text-[var(--action)] underline-offset-2 hover:underline" onClick={() => openLink(sent.url!)}>
                  See it
                </button>
              )}
            </>
          )}
        </span>
      )}
      {/* As on the V3 canvas, the verdicts lead the bar: Approve first */}
      <div className="order-first flex flex-wrap gap-2 pr-1.5">
        <Button size="lg" disabled={!open} onClick={() => openSubmit('approve')}>
          Approve…
        </Button>
        {!gitlab && (
          <Button size="lg" variant="secondary" disabled={!open} onClick={() => openSubmit('requestChanges')}>
            Request changes…
          </Button>
        )}
        <Button size="lg" variant="secondary" disabled={!open} onClick={() => openSubmit('comment')}>
          Comment…
        </Button>
      </div>
      {verdict && open && (
        <SubmitDialog
          state={state}
          pr={pr}
          verdict={verdict}
          verdicts={verdicts}
          drafts={list}
          outside={outside}
          summary={summary}
          setSummary={setSummary}
          gitlab={gitlab}
          filesKnown={filesKnown}
          onSent={(result) => {
            // What went is not sent again: the summary is cleared once it went, even when a later step failed
            if (result.textSent) setSummary('')
            setSent(result)
          }}
        />
      )}
    </section>
  )
}
