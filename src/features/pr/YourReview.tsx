import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, CircleAlert, Upload, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { api, isAppError, messageOf, type Draft, type PrDetail, type Sent, type Verdict } from '@/lib/api'
import { hunkOf, rowAt } from '@/lib/diff'
import { openLink } from '@/lib/links'
import { prKey, useConnectors, useDrafts } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { VERDICTS, verdictsFor } from '@/lib/verdicts'
import { linesText, showInDiff } from './places'
import type { usePr } from './usePr'

type PrState = ReturnType<typeof usePr>

/** What the dialog's button says: the verdict and that it publishes */
const PUBLISH_LABEL: Record<Verdict, string> = {
  approve: 'Approve and publish',
  requestChanges: 'Request changes and publish',
  comment: 'Publish comments',
}

/** How a published review is told back: "Approved · 2 comments" */
const PUBLISHED_AS: Record<Verdict, string> = { approve: 'Approved', requestChanges: 'Changes requested', comment: 'Commented' }

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * The dialog that publishes your review on the host at once: the verdict, the summary, and the comments ticked. If it
 * fails, nothing of it is lost: it stays here to publish again. When the host's answer is lost (it may have the review
 * anyway), LeafDiff looks before offering to send again, so a retry never makes two.
 */
function PublishDialog({
  state,
  pr,
  verdict,
  verdicts,
  drafts,
  outside,
  summary,
  setSummary,
  host,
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
  /** "GitHub" or "GitLab" */
  host: string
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
  const review = () => ({
    headSha: pr.headSha,
    verdict,
    body: summary,
    outside,
    only: drafts.filter((d) => !skipped.has(d.id)).map((d) => d.id),
  })
  const published = (result: Sent) => {
    onSent({ ...result, verdict })
    close()
  }
  const settled = () => {
    void refresh()
    void queryClient.invalidateQueries({ queryKey: ['pr', ...prKey(id)] })
  }

  const remove = useMutation({ mutationFn: (draftId: number) => api.draftRemove(id, draftId), onSettled: refresh })
  // Did the review get there, after all? Asked with what was being sent, before you can send it again
  const check = useMutation({
    mutationFn: (sending: ReturnType<typeof review>) => api.reviewCheckSent(id, sending),
    onSuccess: (result) => result && published(result),
    onSettled: settled,
  })
  const submit = useMutation({
    mutationFn: (sending: ReturnType<typeof review>) => api.reviewSubmit(id, sending),
    onMutate: () => check.reset(),
    onSuccess: published,
    onError: (e, sending) => {
      if (isAppError(e) && e.kind === 'network' && !gitlab) check.mutate(sending)
    },
    onSettled: settled,
  })
  const busy = submit.isPending || check.isPending

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && !useApp.getState().paletteOpen && openSubmit(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openSubmit, busy])

  const sending = drafts.filter((d) => !skipped.has(d.id))
  const inText = sending.filter((d) => !d.path || outside.includes(d.id)).length
  const onLines = sending.length - inText
  // The files say which lines and files the diff still shows. Without a comment on either there is nothing to wait for
  const waiting = !filesKnown && sending.some((d) => d.path)
  const empty = verdict !== 'approve' && !summary.trim() && sending.length === 0
  const needsText = verdict === 'requestChanges' && !summary.trim() && inText === 0
  const blocked = waiting || empty || needsText

  // Why it wasn't published, once LeafDiff knows whether it was
  const lost = isAppError(submit.error) && submit.error.kind === 'network' && !gitlab
  const failure = !submit.error
    ? null
    : !lost
      ? messageOf(submit.error)
      : check.isPending
        ? null
        : check.isError
          ? `${host} did not answer, and LeafDiff couldn't check whether the review got there (${messageOf(check.error)}). Look at the pull request before publishing again.`
          : `${host} did not answer, and the review isn't on the pull request: nothing was posted.`
  const failed = !!failure || check.isError

  // In the body, as the window's other dialogs: the pane's entry animation would otherwise hold it in the pane
  return createPortal(
    <div className="fade fixed inset-0 top-[var(--chrome)] z-40 flex items-start justify-center bg-scrim px-4 pt-16 pb-4" onMouseDown={(e) => e.target === e.currentTarget && !busy && close()}>
      <div role="dialog" aria-modal="true" aria-labelledby="submit-title" className="pop flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-[22px] bg-card shadow-float">
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <h2 id="submit-title" className="text-sm font-semibold">
            Publish your review
          </h2>
          <span className="truncate font-mono text-xs text-muted-foreground">
            {pr.repo}
            {gitlab ? '!' : '#'}
            {pr.number}
          </span>
          <Button className="ml-auto" variant="ghost" size="icon-sm" aria-label="Close" disabled={busy} onClick={close}>
            <X className="size-4" />
          </Button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
          {failure && (
            <div role="alert" className="flex gap-2.5 rounded-[12px] bg-[color-mix(in_srgb,var(--t-f)_12%,transparent)] px-3 py-2.5 text-[0.8125rem] leading-normal shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--t-f)_40%,transparent)]">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-[var(--t-f)]" aria-hidden />
              <span>
                <strong className="font-semibold">Not published.</strong> {failure} Your verdict, summary and comments are kept on this computer.
              </span>
            </div>
          )}
          <div role="radiogroup" aria-label="Verdict" className="flex self-start rounded-md bg-muted p-0.5">
            {verdicts.map((v) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={verdict === v}
                disabled={busy}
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
              readOnly={busy}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="What you think overall"
              className="resize-y rounded-[10px] border border-transparent bg-background px-2.5 py-2 text-sm outline-none focus:border-ring"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Published with this review</span>
            {drafts.length === 0 ? (
              <p className="text-sm text-muted-foreground">No comments on lines: only the verdict and the summary are published. Click a line in Files to comment on it.</p>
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
                        disabled={busy}
                        aria-label={`Publish the comment${d.path ? ` on ${d.path} ${linesText(d) || 'as a whole'}` : ''}`}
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
                          {d.path ? (
                            <button
                              type="button"
                              className="truncate font-mono underline-offset-2 hover:underline"
                              onClick={() => {
                                close()
                                showInDiff(d.path!, d.line, d.side)
                              }}
                            >
                              {d.path} · {linesText(d) || 'the whole file'}
                            </button>
                          ) : (
                            <span>On the whole pull request</span>
                          )}
                          {loose && d.path && <span className="rounded bg-muted px-1.5">can't be placed in the diff: goes in the summary</span>}
                        </span>
                        <span className="line-clamp-3 text-sm whitespace-pre-wrap">{d.body}</span>
                      </div>
                      <Button size="xs" variant="ghost" disabled={busy || remove.isPending} onClick={() => remove.mutate(d.id)}>
                        Delete
                      </Button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <Upload className="size-3.5 shrink-0" aria-hidden />
            <span>
              Published on {host} at once, under your account: the verdict, the summary and every comment on its line
              {gitlab && onLines > 0 ? ' (each comment as a discussion)' : ''}. Everyone on the pull request will see it.
            </span>
          </p>
          {remove.error && <p className="text-sm text-[var(--sev-high)]">{messageOf(remove.error)}</p>}
        </div>
        <div className="flex items-center gap-2 border-t px-4 py-3">
          {busy ? (
            <span role="status" className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">
              <Spinner />
              {submit.isPending
                ? `Publishing on ${host}: ${[
                    verdict === 'approve' ? 'your approval' : verdict === 'requestChanges' ? 'your request for changes' : '',
                    summary.trim() || inText > 0 ? 'the summary' : '',
                    onLines > 0 ? `${plural(onLines, 'comment')} on ${onLines === 1 ? 'its line' : 'their lines'}` : '',
                  ]
                    .filter(Boolean)
                    .join(', ')}…`
                : `${host} did not answer: checking whether the review got there…`}
            </span>
          ) : (
            <span className="min-w-0 flex-1 text-xs text-muted-foreground">
              {waiting
                ? 'Waiting for the files, to place the comments on their lines.'
                : needsText
                  ? 'Say what should change in the summary.'
                  : empty
                    ? 'Write a summary or draft a comment first.'
                    : `${plural(onLines, 'comment')} on lines${inText > 0 ? `, ${inText} in the summary` : ''}. Closing keeps your review here, unpublished.`}
            </span>
          )}
          <Button variant="ghost" size="sm" disabled={busy} onClick={close}>
            Keep as draft
          </Button>
          <Button size="sm" disabled={blocked || busy} onClick={() => submit.mutate(review())}>
            {busy && <Spinner />} {failed ? 'Retry publishing' : PUBLISH_LABEL[verdict]}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** Your review: what isn't published yet, the verdicts that open the dialog, and what was published */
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
  const host = gitlab ? 'GitLab' : 'GitHub'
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
  // A comment on a whole file goes on it while the pull request still changes it
  const changed = (path: string) => (state.files.data ?? []).some((f) => f.path === path)
  const outside = filesKnown ? list.filter((d) => d.path && (filesFailed || (d.line ? !placed(d) : !changed(d.path)))).map((d) => d.id) : []
  const open = pr.state === 'OPEN'
  const verdicts = verdictsFor(gitlab)
  // Never on a closed pull request, however the dialog was asked for
  const verdict = open && submitting && verdicts.includes(submitting) ? submitting : null
  // A dialog that can't open is forgotten, not kept for later: it must not appear on its own if things change
  const refused = !!submitting && !verdict
  useEffect(() => {
    if (refused) openSubmit(null)
  }, [refused, openSubmit])
  // Something written and not published yet: the drafts, or a summary left in a closed dialog
  const unpublished = list.length > 0 || summary.trim() !== ''

  return (
    <section aria-labelledby="your-review" className="flex flex-col gap-2 py-3.5">
      {sent && !sent.failed && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[14px] bg-[color-mix(in_srgb,var(--t-d)_12%,transparent)] px-3.5 py-2.5 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--t-d)_35%,transparent)]">
          <Check className="size-[1.125rem] shrink-0 text-[var(--t-d)]" aria-hidden />
          <span className="flex min-w-[12.5rem] flex-1 flex-col gap-0.5">
            <span className="text-[0.8125rem] font-semibold">Review published on {host}</span>
            <span className="text-xs text-muted-foreground">
              {PUBLISHED_AS[sent.verdict]}
              {sent.comments > 0 ? ` · ${plural(sent.comments, 'comment')}` : ''} · published from LeafDiff
            </span>
          </span>
          {sent.url && (
            <Button size="sm" variant="ghost" className="text-[var(--action)]" onClick={() => openLink(sent.url!)}>
              View on {host}
            </Button>
          )}
          <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={() => setSent(null)}>
            <X className="size-4" />
          </Button>
        </div>
      )}
      {sent?.failed && (
        <p role="alert" className="px-1.5 text-xs text-[var(--sev-high)]">
          Partly published: {plural(sent.comments, 'comment')}
          {sent.verdictSent && sent.verdict === 'approve' ? ', the approval' : ''}
          {sent.textSent ? ', the summary' : ''}. {sent.failed} Publish again to send the rest.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {/* As on the V3 canvas, the verdicts lead the bar: Approve first */}
        <div className="flex flex-wrap gap-2 pr-1.5">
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
        <h2 id="your-review" className="pl-1.5 text-[0.8125rem] font-semibold">
          Your review
        </h2>
        {unpublished && open ? (
          // Until it is published, nobody else sees it: say so wherever you are on the pull request
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-[12px] bg-t-w-bg py-1 pr-1 pl-3 text-[0.8125rem]">
            <span className="size-2 shrink-0 rounded-full bg-[var(--t-w)]" aria-hidden />
            <span className="min-w-0 flex-1 truncate" title={`Only you see ${list.length > 1 ? 'them' : 'it'} until you publish`}>
              {list.length > 0 ? `${plural(list.length, 'comment')} not published yet` : 'A summary not published yet'}
            </span>
            <Button size="sm" onClick={() => openSubmit('comment')}>
              Publish…
            </Button>
          </span>
        ) : (
          <span className="text-sm text-muted-foreground">· nothing to publish</span>
        )}
      </div>
      {verdict && open && (
        <PublishDialog
          state={state}
          pr={pr}
          verdict={verdict}
          verdicts={verdicts}
          drafts={list}
          outside={outside}
          summary={summary}
          setSummary={setSummary}
          host={host}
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
