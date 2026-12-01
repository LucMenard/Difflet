import { useMutation, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Markdown } from '@/components/Markdown'
import { Mark, Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { api, messageOf, type PrDetail, type Question } from '@/lib/api'
import { excerpt } from '@/lib/diff'
import { agentFor, buildContext, DEFAULT_QUESTION, itemKey, itemTitle, type Item } from '@/lib/items'
import { useItemQuestions, useQuestion, useSettings } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { SeverityBadge } from '@/features/pr/AgentReview'
import { where } from '@/features/pr/places'
import { prRef, useLogin, usePr } from '@/features/pr/usePr'

/** The agent type asked about threads, files and lines when Settings names none */
export const DEFAULT_EXPLAIN_AGENT = 'code-reviewer'

const STATES: Record<string, string> = {
  failed: 'The answer failed',
  stopped: 'Stopped',
  interrupted: 'Interrupted (Sprocket or its agents stopped)',
}

function lineOf(item: Item): { path: string; line: number } | null {
  if (item.kind === 'finding' && item.finding.file && item.finding.line) return { path: item.finding.file, line: item.finding.line }
  if (item.kind === 'line') return { path: item.path, line: item.line }
  return null
}

function Turns({ question }: { question: Question }) {
  const end = useRef<HTMLDivElement>(null)
  const last = question.turns[question.turns.length - 1]
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [question.turns.length, last?.answer?.length])
  return (
    <div className="flex flex-col gap-4">
      {question.turns.map((turn, i) => {
        const current = i === question.turns.length - 1
        return (
          <div key={turn.at + i} className="flex flex-col gap-2">
            <p className="self-end rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap">{turn.question}</p>
            <div className="flex gap-2">
              <Mark className="mt-1 size-4 shrink-0" />
              <div className="min-w-0 flex-1">
                {turn.answer ? <Markdown text={turn.answer} /> : null}
                {current && question.state === 'running' && <Spinner className="mt-1 size-4" label="Answering" />}
                {current && question.state !== 'running' && question.state !== 'done' && (
                  <p className="text-xs text-muted-foreground">
                    {STATES[question.state] ?? question.state}
                    {question.error ? `: ${question.error}` : ''}
                  </p>
                )}
              </div>
            </div>
          </div>
        )
      })}
      <div ref={end} />
    </div>
  )
}

/** The side panel where an item is explained: the question, the answer as it comes, and follow-ups. */
export function ExplainPanel({ repo, number, item }: { repo: string; number: number; item: Item }) {
  const close = useApp((s) => s.explain)
  const state = usePr(repo, number)
  const pr: PrDetail | undefined = state.detail.data
  const key = itemKey(item)
  const asked = useItemQuestions(repo, number)
  const [fresh, setFresh] = useState(false)
  const [justAsked, setJustAsked] = useState<string | null>(null)
  const id = fresh ? undefined : (justAsked ?? asked.data?.[key])
  const question = useQuestion(id)
  const settings = useSettings()
  const login = useLogin()
  const queryClient = useQueryClient()
  const [text, setText] = useState('')
  const [fromReviewer, setFromReviewer] = useState(false)

  const agent = agentFor(item, settings.data?.explainAgent ?? DEFAULT_EXPLAIN_AGENT)
  const reviewerJob = item.kind === 'finding' ? item.finding.jobIds[0] ?? null : null

  const ask = useMutation({
    mutationFn: async (questionText: string) => {
      if (!pr) throw new Error('The pull request is still loading')
      const at = lineOf(item)
      const rows = at ? state.diffs.get(at.path) : undefined
      const context = buildContext(pr, item, at && rows ? excerpt(rows, at.line) : null)
      return api.ask({
        item: key,
        agentType: agent,
        context,
        question: questionText,
        pullRequest: prRef(pr),
        fromJob: fromReviewer ? reviewerJob : null,
        askedBy: login,
      })
    },
    onSuccess: (q) => {
      setJustAsked(q.id)
      setFresh(false)
      setText('')
      queryClient.setQueryData(['question', q.id], q)
      void queryClient.invalidateQueries({ queryKey: ['item-questions', repo, number] })
    },
  })
  const followUp = useMutation({
    mutationFn: (questionText: string) => api.followUp(id!, questionText),
    onSuccess: (q) => {
      setText('')
      queryClient.setQueryData(['question', q.id], q)
    },
  })
  const stop = useMutation({
    mutationFn: () => api.cancelQuestion(id!),
    onSuccess: (q) => queryClient.setQueryData(['question', q.id], q),
  })

  const q = question.data
  const running = q?.state === 'running'
  const pending = ask.isPending || followUp.isPending
  const error = ask.error ?? followUp.error ?? stop.error ?? question.error

  const submit = () => {
    const value = text.trim()
    if (q && !fresh) followUp.mutate(value || 'Go on.')
    else ask.mutate(value || DEFAULT_QUESTION)
  }

  return (
    <aside aria-label="Explanation" className="flex w-[26rem] shrink-0 flex-col border-l bg-background">
      <div className="flex items-center gap-2 border-b px-4 py-2">
        <Mark className="size-4" />
        <span className="text-sm font-semibold">Explain</span>
        <span className="truncate text-xs text-muted-foreground">· {agent}</span>
        <Button className="ml-auto" variant="ghost" size="icon-sm" aria-label="Close" onClick={() => close(null)}>
          <X className="size-4" />
        </Button>
      </div>
      <div className="flex flex-col gap-1 border-b px-4 py-3">
        <div className="flex items-start gap-2">
          {item.kind === 'finding' && <SeverityBadge severity={item.finding.severity} />}
          <span className="text-sm font-medium">{itemTitle(item)}</span>
        </div>
        {item.kind === 'finding' && <span className="font-mono text-xs text-muted-foreground">{where(item.finding)}</span>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {id && question.isPending ? (
          <Spinner className="size-6" />
        ) : q && !fresh ? (
          <Turns question={q} />
        ) : (
          <p className="text-sm text-muted-foreground">
            Ask {agent} about this, with the pull request's code at hand. It only reads: it can't change a file or run a command.
          </p>
        )}
        {error && <p className="mt-3 text-sm text-[var(--sev-high)]">{messageOf(error)}</p>}
      </div>
      <form
        className="flex flex-col gap-2 border-t p-3"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {(!q || fresh) && reviewerJob && (
          <label className="flex items-start gap-2 text-xs text-muted-foreground">
            <input type="checkbox" className="mt-0.5" checked={fromReviewer} onChange={(e) => setFromReviewer(e.target.checked)} />
            <span>Ask the reviewer that found it, in a copy of its session: it knows why it flagged this, but it costs more.</span>
          </label>
        )}
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              submit()
            }
          }}
          rows={3}
          maxLength={4000}
          disabled={running || pending}
          placeholder={q && !fresh ? 'Ask a follow-up…' : DEFAULT_QUESTION}
          aria-label="Your question"
          className="resize-none rounded-md border bg-background px-2.5 py-2 text-sm outline-none focus:border-ring disabled:opacity-60"
        />
        <div className="flex items-center gap-2">
          {q && !fresh && (
            <span className="text-xs text-muted-foreground">${q.costUsd.toFixed(2)}</span>
          )}
          {q && !fresh && !running && (
            <Button type="button" size="sm" variant="ghost" onClick={() => setFresh(true)}>
              New question
            </Button>
          )}
          <div className="ml-auto flex gap-2">
            {running && (
              <Button type="button" size="sm" variant="outline" disabled={stop.isPending} onClick={() => stop.mutate()}>
                Stop
              </Button>
            )}
            <Button type="submit" size="sm" disabled={running || pending || !pr}>
              {pending ? <Spinner /> : null}
              {q && !fresh ? 'Ask' : 'Explain'}
            </Button>
          </div>
        </div>
      </form>
    </aside>
  )
}
