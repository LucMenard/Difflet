import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { api, messageOf, type Draft, type PrDetail, type Sent, type Verdict } from '@/lib/api'
import { showsLine } from '@/lib/diff'
import { openLink } from '@/lib/links'
import { prKey, useConnectors, useDrafts } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { showInDiff } from './places'
import type { usePr } from './usePr'

type PrState = ReturnType<typeof usePr>

const VERDICTS: Record<Verdict, string> = {
  comment: 'Comment',
  requestChanges: 'Request changes',
  approve: 'Approve',
}

/** A draft's text, saved when you leave the box */
function DraftRow({ draft, outside, locked, onSave, onRemove }: { draft: Draft; outside: boolean; locked: boolean; onSave: (body: string) => void; onRemove: () => void }) {
  const [text, setText] = useState(draft.body)
  return (
    <li className="flex flex-col gap-1.5 border-b px-4 py-3 last:border-b-0">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {draft.path && draft.line ? (
          <button type="button" className="font-mono underline-offset-2 hover:underline" onClick={() => showInDiff(draft.path!, draft.line)}>
            {draft.path}:{draft.line}
          </button>
        ) : (
          <span>On the whole pull request</span>
        )}
        {outside && <span className="rounded bg-muted px-1.5">not in the diff any more: goes in the review's text</span>}
        <Button className="ml-auto" size="xs" variant="ghost" disabled={locked} onClick={onRemove}>
          Remove
        </Button>
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        readOnly={locked}
        onBlur={() => {
          // Emptied: the draft keeps its text (Remove takes it away), so what you see is what is sent
          if (!text.trim()) setText(draft.body)
          else if (text !== draft.body) onSave(text)
        }}
        rows={Math.min(8, Math.max(2, text.split('\n').length))}
        aria-label={`Draft comment${draft.path ? ` on ${draft.path}:${draft.line}` : ''}`}
        className="resize-y rounded-md border bg-background px-2.5 py-2 text-sm outline-none focus:border-ring"
      />
    </li>
  )
}

/** Your review: the drafts, the review's text, and the verdict that sends them all */
export function YourReview({ state, pr }: { state: PrState; pr: PrDetail }) {
  const { id, diffs } = state
  const drafts = useDrafts(id)
  const connectors = useConnectors()
  const queryClient = useQueryClient()
  const [text, setText] = useState('')
  const [confirming, setConfirming] = useState<Verdict | null>(null)
  const [sent, setSent] = useState<(Sent & { verdict: Verdict }) | null>(null)
  const gitlab = connectors.data?.find((c) => c.id === id.connector)?.kind === 'gitlab'
  const list = drafts.data ?? []
  // A draft whose line the diff no longer shows can't go on it: it goes in the review's text. Known once the files are read
  const filesRead = !!state.files.data
  const outside = filesRead ? list.filter((d) => d.path && d.line && !showsLine(diffs.get(d.path) ?? [], d.line)).map((d) => d.id) : []
  const refreshDrafts = () => queryClient.invalidateQueries({ queryKey: ['drafts', ...prKey(id)] })

  const save = useMutation({ mutationFn: (d: { id: number; body: string }) => api.draftUpdate(id, d.id, d.body), onSettled: refreshDrafts })
  const remove = useMutation({ mutationFn: (draftId: number) => api.draftRemove(id, draftId), onSettled: refreshDrafts })
  const submit = useMutation({
    mutationFn: (verdict: Verdict) => api.reviewSubmit(id, { headSha: pr.headSha, verdict, body: text, outside }),
    onSuccess: (result, verdict) => {
      // What went is not sent again: the text is cleared once it went, even when a later step failed
      if (result.textSent) setText('')
      setConfirming(null)
      setSent({ ...result, verdict })
    },
    onError: () => setConfirming(null),
    onSettled: () => {
      void refreshDrafts()
      void queryClient.invalidateQueries({ queryKey: ['pr', ...prKey(id)] })
    },
  })

  const open = pr.state === 'OPEN'
  const verdicts: Verdict[] = gitlab ? ['comment', 'approve'] : ['comment', 'requestChanges', 'approve']
  const onLines = list.length - outside.length - list.filter((d) => !d.path).length
  const inText = list.length - onLines
  const locked = !!confirming || submit.isPending

  return (
    <section aria-labelledby="your-review" className="overflow-hidden rounded-lg border">
      <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2">
        <h2 id="your-review" className="text-sm font-semibold">
          Your review
        </h2>
        <span className="text-xs text-muted-foreground">
          · {list.length === 0 ? 'no comment drafted' : `${list.length} comment${list.length > 1 ? 's' : ''} drafted, not sent`}
        </span>
      </div>
      {list.length > 0 && (
        <ul>
          {list.map((d) => (
            <DraftRow
              key={d.id}
              draft={d}
              outside={outside.includes(d.id)}
              locked={locked}
              onSave={(body) => save.mutate({ id: d.id, body })}
              onRemove={() => remove.mutate(d.id)}
            />
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-2 border-t px-4 py-3">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          disabled={!open}
          placeholder={open ? "The review's text (what you think overall)" : 'This pull request is closed'}
          aria-label="The review's text"
          className="resize-y rounded-md border bg-background px-2.5 py-2 text-sm outline-none focus:border-ring disabled:opacity-60"
        />
        {confirming ? (
          <div role="alertdialog" aria-label="Send the review" className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm">
            <span className="flex-1">
              Send as <strong>{VERDICTS[confirming]}</strong>
              {onLines > 0 ? ` with ${onLines} comment${onLines > 1 ? 's' : ''} on lines` : ''}
              {gitlab && onLines > 0 ? ', each as a discussion' : ''}
              {inText > 0 ? `${onLines > 0 ? ' and' : ' with'} ${inText} in the review's text` : ''}? Everyone on the pull request will see it.
            </span>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
              Cancel
            </Button>
            <Button size="sm" disabled={submit.isPending} onClick={() => submit.mutate(confirming)}>
              {submit.isPending && <Spinner />} Send
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {sent && !sent.failed && (
              <span className="mr-auto text-xs text-muted-foreground">
                Sent as {VERDICTS[sent.verdict]}
                {sent.comments ? ` with ${sent.comments} comment${sent.comments > 1 ? 's' : ''}` : ''}.{' '}
                {sent.url && (
                  <button type="button" className="text-[var(--action)] underline-offset-2 hover:underline" onClick={() => openLink(sent.url!)}>
                    See it
                  </button>
                )}
              </span>
            )}
            {verdicts.map((v) => (
              <Button
                key={v}
                size="sm"
                variant={v === 'approve' ? 'default' : 'outline'}
                className={cn(v === 'requestChanges' && 'text-[var(--sev-high)]')}
                disabled={!open || submit.isPending || !filesRead}
                title={!filesRead ? 'Waiting for the files, to place the comments on their lines' : undefined}
                onClick={() => {
                  setSent(null)
                  submit.reset()
                  setConfirming(v)
                }}
              >
                {VERDICTS[v]}…
              </Button>
            ))}
          </div>
        )}
        {submit.error && <p className="text-sm text-[var(--sev-high)]">{messageOf(submit.error)}</p>}
        {sent?.failed && (
          <p className="text-sm text-[var(--sev-high)]">
            Partly sent: {sent.comments} comment{sent.comments === 1 ? '' : 's'}
            {sent.verdictSent && sent.verdict === 'approve' ? ', the approval' : ''}
            {sent.textSent ? ", the review's text" : ''}. {sent.failed} Send again to send the rest.
          </p>
        )}
        {(save.error || remove.error) && <p className="text-sm text-[var(--sev-high)]">{messageOf(save.error ?? remove.error)}</p>}
      </div>
    </section>
  )
}
