import { useMutation, useQueryClient } from '@tanstack/react-query'
import { memo, useMemo, useState, type MouseEvent } from 'react'
import { Markdown } from '@/components/Markdown'
import { Mark, Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { useAsk } from '@/features/explain/useAsk'
import { api, messageOf, type ConnectorKind, type Draft, type Finding, type NewDraft, type PrFile, type PrId, type Thread } from '@/lib/api'
import { hunkOf, placeOf, rowAt, rowShowing, type DiffRow, type Side } from '@/lib/diff'
import { draftFromFinding, draftOnRows, suggestionFor } from '@/lib/drafting'
import { DEFAULT_QUESTION } from '@/lib/items'
import { prKey, useQuestion } from '@/lib/queries'
import { useApp } from '@/lib/store'
import type { Token } from '@/lib/syntax'
import { cn } from '@/lib/utils'
import { SeverityBadge } from './AgentReview'
import { useAddDraft } from './drafts'
import { linesText } from './places'
import { ThreadCard } from './ThreadCard'
import { useColouredRows } from './useColours'

/** A line of a file's diff, by the side it counts in: it stays the same line when the diff is read again */
export interface Place {
  side: Side
  line: number
}

/** The lines selected in a file's diff, from the one clicked first (`a`) to the one clicked last (`b`) */
export interface Selection {
  a: Place
  b: Place
}

/** A line's code in its colours (bold 2, italic 1, as Shiki numbers them) */
function Code({ tokens }: { tokens: Token[] }) {
  return tokens.map((t, i) => (
    <span
      key={i}
      style={{
        color: t.color,
        fontStyle: t.fontStyle && t.fontStyle & 1 ? 'italic' : undefined,
        fontWeight: t.fontStyle && t.fontStyle & 2 ? 600 : undefined,
      }}
    >
      {t.content}
    </span>
  ))
}

const ROW_BG: Record<string, string> = {
  add: 'bg-[var(--add-bg)] text-[var(--add-fg)]',
  del: 'bg-[var(--del-bg)] text-[var(--del-fg)]',
  ctx: '',
}

const SEVERITY_NAMES = { high: 'High', medium: 'Medium', low: 'Low' } as const

interface Items {
  findings: Finding[]
  threads: Thread[]
  drafts: Draft[]
  /** The question asked about this line, by its id */
  answer?: string
}

/**
 * The row a thread sits under, or -1 when this diff has no line for it: a thread on the file as a whole, or one left
 * on an older version (its line number then counts in that version, and would point at other code here).
 */
function rowOf(thread: Thread, rows: DiffRow[]): number {
  if (!thread.line || thread.outdated) return -1
  return rowShowing(rows, thread.side ?? 'new', thread.line)
}

/** Where a thread with no line in this diff was left, as far as the host says */
function whereOf(thread: Thread): string {
  const line = thread.outdated ? (thread.originalLine ?? thread.line) : (thread.line ?? thread.originalLine)
  if (line) return `${thread.outdated ? 'was line' : 'line'} ${line}`
  return thread.outdated ? 'on an older version' : 'on the file'
}

/** What sits under each line, by `side:line` */
function itemsByPlace(path: string, rows: DiffRow[], findings: Finding[], threads: Thread[], drafts: Draft[], answers: Map<number, string>) {
  const by = new Map<string, Items>()
  const at = (key: string) => {
    let entry = by.get(key)
    if (!entry) by.set(key, (entry = { findings: [], threads: [], drafts: [] }))
    return entry
  }
  for (const f of findings) if (f.file === path && f.line) at(`new:${f.endLine ?? f.line}`).findings.push(f)
  // Every thread on a line the diff shows, the resolved ones too (they start folded)
  for (const t of threads) {
    if (t.path !== path) continue
    const row = rowOf(t, rows)
    const place = row >= 0 ? placeOf(rows[row]) : null
    if (place) at(`${place.side}:${place.line}`).threads.push(t)
  }
  for (const d of drafts) if (d.path === path && d.line) at(`${d.side}:${d.line}`).drafts.push(d)
  for (const [line, id] of answers) at(`new:${line}`).answer = id
  return by
}

/** A finding the agent left on this line: add it to your review, talk about it, or dismiss it */
function FindingNote({ id, finding, drafted, draft }: { id: PrId; finding: Finding; drafted: boolean; draft: (() => NewDraft) | null }) {
  const explain = useApp((s) => s.explain)
  const queryClient = useQueryClient()
  const publish = useAddDraft(id)
  const dismiss = useMutation({
    mutationFn: () => api.dismissFinding(id, String(finding.id), null, false),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['dismissed', ...prKey(id)] }),
  })
  return (
    <div className="flex flex-col gap-1.5 rounded-[12px] bg-t-w-bg px-3.5 py-3">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Mark className="size-3.5" />
        <span>
          {finding.foundBy[0] ?? 'Agent'} · {SEVERITY_NAMES[finding.severity]}
        </span>
        <SeverityBadge severity={finding.severity} />
        {drafted && <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">In your review</span>}
      </div>
      <div className="text-sm font-medium">{finding.title}</div>
      <Markdown text={finding.body} className="text-muted-foreground" />
      <div className="flex flex-wrap items-center gap-1.5">
        {draft && !drafted && (
          <Button size="xs" disabled={publish.isPending} onClick={() => publish.mutate(draft())} title="Add it to your review as a comment">
            Add to review
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={() => explain({ kind: 'finding', finding })}>
          Talk about this
        </Button>
        <Button size="xs" variant="ghost" disabled={dismiss.isPending} onClick={() => dismiss.mutate()}>
          Dismiss
        </Button>
        {(publish.error || dismiss.error) && <span className="text-xs text-[var(--sev-high)]">{messageOf(publish.error ?? dismiss.error)}</span>}
      </div>
    </div>
  )
}

/** A comment of yours on this line, or on the whole file, not sent yet */
export function PendingComment({ id, draft }: { id: PrId; draft: Draft }) {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<string | null>(null)
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['drafts', ...prKey(id)] })
  const save = useMutation({ mutationFn: (body: string) => api.draftUpdate(id, draft.id, body), onSuccess: () => setEditing(null), onSettled: refresh })
  const remove = useMutation({ mutationFn: () => api.draftRemove(id, draft.id), onSettled: refresh })
  return (
    <div className="flex flex-col gap-1.5 rounded-[12px] bg-card px-3 py-2">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">You</span>
        <span>on {linesText(draft) || 'the whole file'}</span>
        <span className="rounded bg-[var(--sev-medium)]/15 px-1.5 py-0.5 font-medium text-[var(--sev-medium)]">Pending</span>
        {editing === null && (
          <span className="ml-auto flex gap-1">
            <Button size="xs" variant="ghost" onClick={() => setEditing(draft.body)}>
              Edit
            </Button>
            <Button size="xs" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Delete
            </Button>
          </span>
        )}
      </div>
      {editing === null ? (
        <div className="text-sm whitespace-pre-wrap">{draft.body}</div>
      ) : (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (editing.trim()) save.mutate(editing)
          }}
        >
          <textarea
            autoFocus
            value={editing}
            onChange={(e) => setEditing(e.target.value)}
            rows={Math.min(10, Math.max(3, editing.split('\n').length))}
            aria-label={`Your comment on ${linesText(draft) || 'the whole file'}`}
            className="resize-y rounded-[10px] border border-transparent bg-background px-2.5 py-2 text-sm outline-none focus:border-ring"
          />
          <div className="flex justify-end gap-1.5">
            <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="submit" size="xs" disabled={!editing.trim() || save.isPending}>
              Save
            </Button>
          </div>
        </form>
      )}
      {(save.error || remove.error) && <p className="text-xs text-[var(--sev-high)]">{messageOf(save.error ?? remove.error)}</p>}
    </div>
  )
}

/** What the agent answered about this line: yours alone, until you turn it into a comment */
function InlineAnswer({ id, path, line, questionId, draft }: { id: PrId; path: string; line: number; questionId: string; draft: ((text: string) => NewDraft | null) | null }) {
  const question = useQuestion(questionId)
  const explain = useApp((s) => s.explain)
  const queryClient = useQueryClient()
  const hide = useMutation({
    mutationFn: () => api.itemQuestionForget(id, `line:${path}:${line}`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['item-questions', ...prKey(id)] }),
  })
  const toComment = useAddDraft(id)
  const q = question.data
  const last = q?.turns[q.turns.length - 1]
  const running = q?.state === 'running'
  const answer = last?.answer?.trim() ?? ''
  return (
    <div className="flex flex-col gap-1.5 rounded-[12px] bg-card px-3 py-2">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Mark className="size-3.5" />
        <span className="font-medium text-foreground">{q?.agentType ?? 'Agent'}</span>
        <span>· only you see this</span>
      </div>
      {last && <div className="text-xs text-muted-foreground">{last.question}</div>}
      {answer && <Markdown text={answer} />}
      {(question.isPending || running) && <Spinner className="size-4" label="Answering" />}
      {question.error && <p className="text-xs text-[var(--sev-high)]">{messageOf(question.error)}</p>}
      {q && !running && q.state !== 'done' && <p className="text-xs text-muted-foreground">{q.error ?? `The answer ${q.state}.`}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        {draft && answer && !running && (
          <Button
            size="xs"
            variant="ghost"
            disabled={toComment.isPending || hide.isPending}
            onClick={() => {
              const made = draft(answer)
              // The answer goes away only once the comment is made: a failure keeps it here
              if (made) toComment.mutate(made, { onSuccess: () => hide.mutate() })
            }}
          >
            Turn into comment
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={() => explain({ kind: 'line', path, line })}>
          Ask more
        </Button>
        <Button size="xs" variant="ghost" disabled={hide.isPending} onClick={() => hide.mutate()}>
          Hide
        </Button>
        {(toComment.error || hide.error) && <span className="text-xs text-[var(--sev-high)]">{messageOf(toComment.error ?? hide.error)}</span>}
      </div>
    </div>
  )
}

/** The comment box under the last selected line. Its text is kept above it, so moving the selection keeps what you typed */
export function Composer({
  label,
  text,
  setText,
  suggestion,
  canComment,
  canAsk,
  busy,
  error,
  onAdd,
  onAsk,
  onCancel,
}: {
  label: string
  text: string
  setText: (text: string) => void
  suggestion: string | null
  canComment: boolean
  canAsk: boolean
  busy: boolean
  error: unknown
  onAdd: () => void
  onAsk: () => void
  onCancel: () => void
}) {
  const ready = canComment && !!text.trim() && !busy
  return (
    <form
      className="flex flex-col gap-2 rounded-[10px] border border-transparent bg-background px-3 py-2.5"
      onSubmit={(e) => {
        e.preventDefault()
        if (ready) onAdd()
      }}
    >
      <label htmlFor="composer" className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <textarea
        id="composer"
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            onCancel()
          }
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && ready) {
            e.preventDefault()
            onAdd()
          }
        }}
        rows={Math.min(12, Math.max(3, text.split('\n').length))}
        placeholder={canComment ? 'Leave a comment…' : 'Ask about this…'}
        className="resize-y rounded-[10px] border border-transparent bg-background px-2.5 py-2 font-sans text-sm outline-none focus:border-ring"
      />
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {error ? <span className="mr-auto text-xs text-[var(--sev-high)]">{messageOf(error)}</span> : null}
        {canComment && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!suggestion}
            title={suggestion ? 'Start from the selected lines' : 'Only for lines of the new version'}
            onClick={() => suggestion && setText(text.trim() ? `${text.trimEnd()}\n\n${suggestion}` : suggestion)}
          >
            Suggest a change
          </Button>
        )}
        {canAsk && (
          <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={onAsk}>
            {busy && <Spinner />} Ask Reviewer about this
          </Button>
        )}
        <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        {canComment && (
          <Button type="submit" size="xs" disabled={!ready}>
            Add comment
          </Button>
        )}
      </div>
    </form>
  )
}

/** The comment box with what it does: add the comment as a draft, or ask the agent about the lines */
function LineComposer({
  id,
  kind,
  file,
  rows,
  lo,
  hi,
  open,
  ready,
  text,
  setText,
  onDone,
}: {
  id: PrId
  kind: ConnectorKind
  file: PrFile
  rows: DiffRow[]
  lo: number
  hi: number
  open: boolean
  ready: boolean
  text: string
  setText: (text: string) => void
  /** The comment was added, the question asked, or the box cancelled */
  onDone: () => void
}) {
  const add = useAddDraft(id)
  const ask = useAsk(id)
  const draft = draftOnRows(file, rows, lo, hi, text)
  if (!draft?.line) return null
  return (
    <Composer
      label={`Comment on ${linesText({ line: draft.line, side: draft.side ?? 'new', startLine: draft.startLine ?? null })}`}
      text={text}
      setText={setText}
      suggestion={suggestionFor(kind, rows, lo, hi)}
      canComment={open}
      canAsk={ready && draft.side !== 'old'}
      busy={add.isPending || ask.isPending}
      error={add.error ?? ask.error}
      onCancel={onDone}
      onAdd={() => add.mutate(draft, { onSuccess: onDone })}
      onAsk={() =>
        ask.mutate(
          { item: { kind: 'line', path: file.path, line: draft.line!, startLine: draft.startLine ?? undefined }, question: text.trim() || DEFAULT_QUESTION },
          { onSuccess: onDone },
        )
      }
    />
  )
}

interface DiffViewProps {
  id: PrId
  kind: ConnectorKind
  file: PrFile
  rows: DiffRow[]
  files: PrFile[]
  /** The agent's findings to show: none without Sprocket */
  findings: Finding[]
  draftedFindings: Set<string>
  threads: Thread[]
  drafts: Draft[]
  /** The questions asked about lines of this file: line of the new version → question id */
  answers: Map<number, string>
  /** Whether the pull request takes comments */
  open: boolean
  /** Whether Sprocket answers */
  ready: boolean
  /** The lines selected in this file, and what is typed about them */
  selection: Selection | null
  text: string
  onSelect: (path: string, selection: Selection | null) => void
  onText: (text: string) => void
}

/**
 * A file's diff. Each line is a button: click it to comment on it, Shift+click another to select the range between
 * them (within one hunk). Under a line sit what was said about it: the agent's findings, people's threads, your
 * pending comments, and the agent's answers to you.
 */
export const DiffView = memo(function DiffView({
  id,
  kind,
  file,
  rows,
  files,
  findings,
  draftedFindings,
  threads,
  drafts,
  answers,
  open,
  ready,
  selection,
  text,
  onSelect,
  onText,
}: DiffViewProps) {
  const coloured = useColouredRows(file.path, rows)
  const items = useMemo(() => itemsByPlace(file.path, rows, findings, threads, drafts, answers), [file.path, rows, findings, threads, drafts, answers])
  // The threads of this file that have no line in this diff: left on an older version, or on the file as a whole
  const elsewhere = useMemo(() => threads.filter((t) => t.path === file.path && rowOf(t, rows) < 0), [threads, file.path, rows])
  const above = elsewhere.length > 0 && (
    <div className="flex flex-col gap-2 border-b bg-background px-4 py-2.5 font-sans text-xs leading-[1.375rem]" aria-label="Threads on an older version of this file">
      <span className="text-xs text-muted-foreground">
        {elsewhere.length === 1 ? 'A thread' : `${elsewhere.length} threads`} on a line this diff no longer shows
      </span>
      {elsewhere.map((t) => (
        <div key={t.id} className="rounded-[12px] bg-card px-3 py-2">
          <ThreadCard
            id={id}
            thread={t}
            canReply={open}
            where={<span className="font-mono">{whereOf(t)}</span>}
          />
        </div>
      ))}
    </div>
  )

  if (rows.length === 0) {
    return (
      <>
        {above}
        <p className="p-4 text-sm text-muted-foreground">No diff to show for this file (binary, or too large).</p>
      </>
    )
  }

  // The selection is kept by line, and found again in the rows: when the diff changed and a line is gone, nothing is
  // selected (rather than another line taking its place)
  const ia = selection ? rowAt(rows, selection.a.side, selection.a.line) : -1
  const ib = selection ? rowAt(rows, selection.b.side, selection.b.line) : -1
  const selected = ia >= 0 && ib >= 0
  const lo = selected ? Math.min(ia, ib) : -1
  const hi = selected ? Math.max(ia, ib) : -1
  const interactive = open || ready

  const click = (index: number, e: MouseEvent) => {
    const place = placeOf(rows[index])
    if (!place) return
    // A range stays within one hunk: hosts refuse a comment that spans two
    if (e.shiftKey && selection && ia >= 0 && hunkOf(rows, ia) === hunkOf(rows, index)) onSelect(file.path, { a: selection.a, b: place })
    else onSelect(file.path, { a: place, b: place })
  }
  const done = () => {
    onText('')
    onSelect(file.path, null)
  }

  return (
    <div className="overflow-x-auto font-mono text-[length:var(--code-size)] leading-[var(--code-line)]">
      {above}
      {rows.map((row, i) => {
        const place = placeOf(row)
        if (!place) {
          return (
            <div key={i} className={cn('min-w-max px-3', row.kind === 'hunk' ? 'bg-muted/60 text-muted-foreground' : 'text-muted-foreground italic')}>
              {row.text}
            </div>
          )
        }
        const here = items.get(`${place.side}:${place.line}`)
        const inSelection = i >= lo && i <= hi
        const cells = (
          <>
            <span className="w-[6ch] shrink-0 select-none pr-2 text-right text-muted-foreground">{row.old ?? ''}</span>
            <span className="w-[6ch] shrink-0 select-none pr-2 text-right text-muted-foreground">{row.new ?? ''}</span>
            {interactive && (
              <span className="plus w-4 shrink-0 select-none rounded-sm bg-[var(--run)] text-center font-sans font-semibold text-white" aria-hidden>
                +
              </span>
            )}
            <span className="w-4 shrink-0 select-none text-center opacity-70">{row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''}</span>
            <span className="whitespace-pre pr-6">{coloured?.[i] ? <Code tokens={coloured[i]} /> : row.text}</span>
          </>
        )
        const what = row.kind === 'add' ? ' (added)' : row.kind === 'del' ? ' (removed)' : ''
        return (
          <div key={i} data-place={`${place.side}:${place.line}`}>
            {interactive ? (
              <button
                type="button"
                className={cn('dl', !inSelection && ROW_BG[row.kind])}
                aria-pressed={inSelection}
                aria-label={`Comment on ${file.path} line ${place.line}${what}`}
                onClick={(e) => click(i, e)}
              >
                {cells}
              </button>
            ) : (
              <div className={cn('flex min-w-max', ROW_BG[row.kind])}>{cells}</div>
            )}
            {(here || i === hi) && (
              <div className="flex max-w-4xl flex-col gap-2 border-y bg-background px-4 py-2.5 font-sans text-xs leading-[1.375rem]">
                {here?.findings.map((f) => (
                  <FindingNote
                    key={`f${f.id}`}
                    id={id}
                    finding={f}
                    drafted={draftedFindings.has(String(f.id))}
                    draft={open ? () => draftFromFinding(f, rows, files, false) : null}
                  />
                ))}
                {here?.threads.map((t) => (
                  <div key={t.id} className="rounded-[12px] bg-card px-3 py-2">
                    <ThreadCard id={id} thread={t} canReply={open} />
                  </div>
                ))}
                {here?.drafts.map((d) => (
                  <PendingComment key={`d${d.id}`} id={id} draft={d} />
                ))}
                {here?.answer && ready && (
                  <InlineAnswer
                    id={id}
                    path={file.path}
                    line={place.line}
                    questionId={here.answer}
                    draft={open ? (answer) => draftOnRows(file, rows, i, i, answer) : null}
                  />
                )}
                {i === hi && (
                  <LineComposer id={id} kind={kind} file={file} rows={rows} lo={lo} hi={hi} open={open} ready={ready} text={text} setText={onText} onDone={done} />
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
})
