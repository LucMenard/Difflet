import { MessageCircleQuestion } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { messageOf, type Finding, type PrDetail, type Thread } from '@/lib/api'
import type { DiffRow } from '@/lib/diff'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { SeverityBadge } from './AgentReview'
import type { usePr } from './usePr'

type PrState = ReturnType<typeof usePr>

const ROW_BG: Record<string, string> = {
  add: 'bg-[var(--add-bg)]',
  del: 'bg-[var(--del-bg)]',
  hunk: 'bg-muted/60 text-muted-foreground',
  note: 'text-muted-foreground italic',
  ctx: '',
}

/** Findings and threads shown under the line they point to (the last line of a range) */
function notesAt(path: string, findings: Finding[], threads: Thread[]) {
  const byLine = new Map<number, { findings: Finding[]; threads: Thread[] }>()
  const at = (line: number) => {
    let entry = byLine.get(line)
    if (!entry) byLine.set(line, (entry = { findings: [], threads: [] }))
    return entry
  }
  for (const f of findings) if (f.file === path && f.line) at(f.endLine ?? f.line).findings.push(f)
  for (const t of threads) if (t.path === path && t.line && !t.resolved) at(t.line).threads.push(t)
  return byLine
}

function Diff({ path, rows, findings, threads }: { path: string; rows: DiffRow[]; findings: Finding[]; threads: Thread[] }) {
  const explain = useApp((s) => s.explain)
  const notes = useMemo(() => notesAt(path, findings, threads), [path, findings, threads])
  if (rows.length === 0) return <p className="p-4 text-sm text-muted-foreground">No diff to show for this file (binary, or too large).</p>
  return (
    <div className="overflow-x-auto font-mono text-xs leading-5">
      {rows.map((row, i) => {
        const here = row.new !== null ? notes.get(row.new) : undefined
        return (
          <div key={i} data-line={row.new ?? undefined}>
            <div className={cn('group flex min-w-max', ROW_BG[row.kind])}>
              <span className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground">{row.old ?? ''}</span>
              <span className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground">{row.new ?? ''}</span>
              <span className="w-4 shrink-0 select-none text-muted-foreground">{row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''}</span>
              <span className="whitespace-pre pr-8">{row.text}</span>
              {row.new !== null && row.kind !== 'hunk' && (
                <button
                  type="button"
                  title="Ask about this line"
                  aria-label={`Ask about line ${row.new}`}
                  onClick={() => explain({ kind: 'line', path, line: row.new! })}
                  className="sticky right-1 ml-auto hidden px-1 text-muted-foreground hover:text-foreground group-hover:block"
                >
                  <MessageCircleQuestion className="size-3.5" />
                </button>
              )}
            </div>
            {here && (
              <div className="flex flex-col gap-1.5 border-y bg-background px-4 py-2 font-sans">
                {here.findings.map((f) => (
                  <div key={`f${f.id}`} className="flex items-start gap-2 text-xs">
                    <SeverityBadge severity={f.severity} />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{f.title}</span> <span className="text-muted-foreground">· {f.foundBy[0]}</span>
                    </span>
                    <Button size="xs" variant="outline" onClick={() => explain({ kind: 'finding', finding: f })}>
                      Explain
                    </Button>
                  </div>
                ))}
                {here.threads.map((t) => (
                  <div key={t.id} className="flex items-start gap-2 text-xs">
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{t.comments[0]?.author ?? 'someone'}:</span>{' '}
                      <span className="text-muted-foreground">{t.comments[0]?.body.slice(0, 200)}</span>
                    </span>
                    <Button size="xs" variant="outline" onClick={() => explain({ kind: 'thread', thread: t })}>
                      Explain
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

export function FilesAndDiff({ state, pr }: { state: PrState; pr: PrDetail }) {
  const { files, findings, diffs } = state
  const explain = useApp((s) => s.explain)
  const list = files.data ?? []
  const [current, setCurrent] = useState<string | null>(null)
  const diffRef = useRef<HTMLDivElement>(null)
  const path = current && list.some((f) => f.path === current) ? current : list[0]?.path
  const found = useMemo(() => findings.data ?? [], [findings.data])

  // "Show in diff" from a finding or a thread: pick the file, then scroll to the line
  useEffect(() => {
    const onShow = (e: Event) => {
      const { path, line } = (e as CustomEvent<{ path: string; line: number | null }>).detail
      setCurrent(path)
      requestAnimationFrame(() => {
        const section = diffRef.current
        section?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        const row = line ? section?.querySelector(`[data-line="${line}"]`) : null
        row?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      })
    }
    window.addEventListener('difflet:show', onShow)
    return () => window.removeEventListener('difflet:show', onShow)
  }, [])

  const marked = useMemo(() => {
    const set = new Set<string>()
    for (const f of found) if (f.file) set.add(f.file)
    for (const t of pr.threads) if (!t.resolved) set.add(t.path)
    return set
  }, [found, pr.threads])

  return (
    <section aria-labelledby="files" ref={diffRef} className="overflow-hidden rounded-lg border">
      <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2">
        <h2 id="files" className="text-sm font-semibold">
          Files
        </h2>
        <span className="text-xs text-muted-foreground">
          · {files.data?.length ?? pr.changedFiles} changed <span className="text-[var(--add-fg)]">+{list.reduce((n, f) => n + f.additions, 0)}</span>{' '}
          <span className="text-[var(--del-fg)]">−{list.reduce((n, f) => n + f.deletions, 0)}</span>
        </span>
      </div>
      {files.isPending ? (
        <Spinner className="m-4 size-6" />
      ) : files.error ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">{messageOf(files.error)}</p>
      ) : (
        <div className="flex min-h-64">
          <ul className="max-h-[70vh] w-64 shrink-0 overflow-y-auto border-r py-1">
            {list.map((f) => (
              <li key={f.path}>
                <button
                  type="button"
                  aria-current={f.path === path ? 'true' : undefined}
                  onClick={() => setCurrent(f.path)}
                  title={f.previousPath ? `${f.previousPath} → ${f.path}` : f.path}
                  className={cn('flex w-full items-center gap-2 px-3 py-1 text-left text-xs hover:bg-accent/60', f.path === path && 'bg-accent')}
                >
                  <span className="min-w-0 flex-1 truncate font-mono">
                    {f.path}
                  </span>
                  {marked.has(f.path) && <span role="img" aria-label="Has findings or threads" className="size-1.5 shrink-0 rounded-full bg-[var(--brand)]" />}
                  <span className="shrink-0 text-muted-foreground">
                    <span className="text-[var(--add-fg)]">+{f.additions}</span> <span className="text-[var(--del-fg)]">−{f.deletions}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="min-w-0 flex-1">
            {path && (
              <>
                <div className="flex items-center gap-2 border-b px-3 py-1.5">
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">{path}</span>
                  <Button size="xs" variant="ghost" onClick={() => explain({ kind: 'file', path })}>
                    <MessageCircleQuestion /> Explain this file
                  </Button>
                </div>
                <div className="max-h-[70vh] overflow-y-auto">
                  <Diff path={path} rows={diffs.get(path) ?? []} findings={found} threads={pr.threads} />
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
