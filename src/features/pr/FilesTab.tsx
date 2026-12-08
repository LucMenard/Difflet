import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, MessageCircleQuestion, MessageSquare, MessageSquarePlus } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Resizer } from '@/components/Resizer'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { dragSource } from '@/features/drag/source'
import { api, messageOf, type PrDetail, type PrFile } from '@/lib/api'
import { markOf } from '@/lib/diff'
import { dragKey, type Dragged, type DropTarget } from '@/lib/drag'
import { useLayout } from '@/lib/layout'
import { prKey, useConnectors, useDrafts, useItemQuestions, useViewed } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { useCodeColours } from '@/lib/codeColours'
import { languageOf } from '@/lib/syntax'
import { cn } from '@/lib/utils'
import { DiffView, type Selection } from './DiffView'
import { FileComments } from './FileComments'
import { useFixOffer } from './fixOffer'
import { MarkdownDiff } from './MarkdownDiff'
import type { usePr } from './usePr'

type PrState = ReturnType<typeof usePr>

/** Past this many files, "All files" starts with every file folded */
const MANY_FILES = 40
/** A diff this long starts folded in "All files" */
const LONG_DIFF = 1500
/** Past this many lines in all, "All files" starts with every file folded: each line drawn is a button */
const MANY_LINES = 4000

/** The mark of a file's diff: it changes when the file does, and the file is then to view again */
function fileMark(f: PrFile): string {
  return markOf(f.patch ?? `${f.status}:${f.additions}:${f.deletions}`)
}

/** A Markdown file's two views: its lines, where you comment, or formatted */
function SourceSwitch({ path, rendered, onChange }: { path: string; rendered: boolean; onChange: (rendered: boolean) => void }) {
  return (
    <div role="radiogroup" aria-label={`How ${path} shows`} className="flex shrink-0 gap-0.5 rounded-[9px] bg-card p-0.5">
      {([false, true] as const).map((on) => (
        <button
          key={String(on)}
          type="button"
          role="radio"
          aria-checked={rendered === on}
          onClick={() => onChange(on)}
          className={cn('h-6 rounded-[7px] px-2 text-xs font-semibold text-muted-foreground', rendered === on && 'bg-muted text-foreground')}
        >
          {on ? 'Rendered' : 'Source'}
        </button>
      ))}
    </div>
  )
}

function Stat({ file }: { file: PrFile }) {
  return (
    <span className="shrink-0 text-xs text-muted-foreground">
      <span className="text-[var(--add-fg)]">+{file.additions}</span> <span className="text-[var(--del-fg)]">−{file.deletions}</span>
    </span>
  )
}

/** How many open threads a file has */
function ThreadCount({ count }: { count: number }) {
  if (count === 0) return null
  return (
    <span className="flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground" title={`${count} open thread${count === 1 ? '' : 's'}`}>
      <MessageSquare className="size-3" aria-hidden />
      <span aria-label={`${count} open thread${count === 1 ? '' : 's'}`}>{count}</span>
    </span>
  )
}

function ViewedBox({ viewed, onChange, label }: { viewed: boolean; onChange: (viewed: boolean) => void; label: string }) {
  return (
    <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground" title="Kept in LeafDiff: it doesn't change the host's own Viewed boxes">
      <input type="checkbox" checked={viewed} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      Viewed
    </label>
  )
}

/** The Files tab: the files on the left, then one file's diff or all of them, where you comment on lines. */
export function FilesTab({ state, pr }: { state: PrState; pr: PrDetail }) {
  const { id, files, findings, dismissed, diffs, connected: ready } = state
  const explain = useApp((s) => s.explain)
  const focus = useApp((s) => s.focus)
  const clearFocus = useApp((s) => s.clearFocus)
  // The file whose comment box is open, for a comment on the whole file
  const fileComment = useApp((s) => s.fileComment)
  const commentOnFile = useApp((s) => s.commentOnFile)
  // Ask for a change, kept to one file, where Sprocket offers it on an open pull request of the repository itself
  const askChange = useApp((s) => s.askChange)
  const fixOffer = useFixOffer()
  const prOpen = pr.state === 'OPEN'
  const changeOffer = prOpen && !pr.crossRepository ? fixOffer : null
  const diffMode = useLayout((s) => s.diffMode)
  const setDiffMode = useLayout((s) => s.setDiffMode)
  const fileW = useLayout((s) => s.fileW)
  const connectors = useConnectors()
  const kind = connectors.data?.find((c) => c.id === id.connector)?.kind ?? 'github'
  const drafts = useDrafts(id)
  const asked = useItemQuestions(id)
  const viewed = useViewed(id)
  const queryClient = useQueryClient()

  const list = useMemo(() => files.data ?? [], [files.data])
  const myDrafts = useMemo(() => drafts.data ?? [], [drafts.data])
  const [current, setCurrent] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  // Markdown files: Rendered or Source, as you switched each; the setting for the others
  const colours = useCodeColours()
  const [views, setViews] = useState<Record<string, boolean>>({})
  const isMarkdown = (file: PrFile) => languageOf(file.path, colours.extensions)?.id === 'markdown'
  const isRendered = (file: PrFile) => isMarkdown(file) && (views[file.path] ?? colours.renderMarkdown)
  const sourceSwitch = (file: PrFile) =>
    isMarkdown(file) && <SourceSwitch path={file.path} rendered={isRendered(file)} onChange={(on) => setViews((v) => ({ ...v, [file.path]: on }))} />
  // The lines selected (in one file at a time) and what is typed about them: kept here, so the comment box keeps its
  // text when the selection moves or the diff is read again
  const [selection, setSelection] = useState<({ path: string } & Selection) | null>(null)
  const [text, setText] = useState('')
  const select = useCallback((path: string, s: Selection | null) => setSelection(s ? { path, ...s } : null), [])
  const area = useRef<HTMLDivElement>(null)
  const path = current && list.some((f) => f.path === current) ? current : list[0]?.path
  // The file open, which Ask for a change can keep the agent to
  const setViewingFile = useApp((s) => s.setViewingFile)
  useEffect(() => {
    setViewingFile(path ?? null)
    return () => setViewingFile(null)
  }, [path, setViewingFile])

  // Without Sprocket there are no findings to show; the dismissed ones are never shown here
  const shown = useMemo(() => {
    const gone = dismissed.data ?? {}
    return ready ? (findings.data ?? []).filter((f) => !(String(f.id) in gone)) : []
  }, [ready, findings.data, dismissed.data])
  const draftedFindings = useMemo(() => new Set(myDrafts.map((d) => d.finding).filter((f): f is string => !!f)), [myDrafts])

  // The questions asked about lines, per file: `line:<path>:<n>` → question id
  const answers = useMemo(() => {
    const by = new Map<string, Map<number, string>>()
    if (!ready) return by
    for (const [item, questionId] of Object.entries(asked.data ?? {})) {
      const match = /^line:(.*):(\d+)$/.exec(item)
      if (!match) continue
      let lines = by.get(match[1])
      if (!lines) by.set(match[1], (lines = new Map()))
      lines.set(Number(match[2]), questionId)
    }
    return by
  }, [asked.data, ready])
  const noAnswers = useMemo(() => new Map<number, string>(), [])

  // How many open threads each file has, wherever they sit in it
  const openThreads = useMemo(() => {
    const by = new Map<string, number>()
    for (const t of pr.threads) if (!t.resolved) by.set(t.path, (by.get(t.path) ?? 0) + 1)
    return by
  }, [pr.threads])

  const marked = useMemo(() => {
    const set = new Set<string>()
    for (const f of shown) if (f.file) set.add(f.file)
    for (const t of pr.threads) if (!t.resolved) set.add(t.path)
    for (const d of myDrafts) if (d.path) set.add(d.path)
    return set
  }, [shown, pr.threads, myDrafts])

  // Each file's mark and place in the list, worked out once per list
  const marks = useMemo(() => new Map(list.map((f) => [f.path, fileMark(f)])), [list])
  const indexes = useMemo(() => new Map(list.map((f, i) => [f.path, i])), [list])
  const isViewed = (f: PrFile) => viewed.data?.[f.path] === marks.get(f.path)
  const viewedCount = list.filter(isViewed).length
  const viewedKey = ['viewed', ...prKey(id)]
  const setViewed = useMutation({
    mutationFn: ({ file, on }: { file: PrFile; on: boolean }) => api.setViewed(id, file.path, on ? (marks.get(file.path) ?? fileMark(file)) : null),
    onMutate: async ({ file, on }) => {
      // Shown at once, and folded away once viewed; undone if it couldn't be kept
      await queryClient.cancelQueries({ queryKey: viewedKey })
      const before = queryClient.getQueryData<Record<string, string>>(viewedKey)
      const wasCollapsed = collapsed[file.path]
      queryClient.setQueryData<Record<string, string>>(viewedKey, (old) => {
        const next = { ...old }
        if (on) next[file.path] = marks.get(file.path) ?? fileMark(file)
        else delete next[file.path]
        return next
      })
      setCollapsed((c) => ({ ...c, [file.path]: on }))
      return { before, wasCollapsed }
    },
    onError: (_error, { file }, context) => {
      queryClient.setQueryData(viewedKey, context?.before)
      setCollapsed((c) => {
        const next = { ...c }
        if (context?.wasCollapsed === undefined) delete next[file.path]
        else next[file.path] = context.wasCollapsed
        return next
      })
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: viewedKey }),
  })

  // A file dragged from the list: explain it, or mark it viewed, as the buttons of its diff do
  const dragged = useApp((s) => (s.drag ? dragKey(s.drag) : null))
  const fileDrag = (f: PrFile): Dragged => ({
    kind: 'item',
    key: `file:${f.path}`,
    title: f.path,
    subtitle: 'One file of the pull request',
    targets: [
      ...(changeOffer
        ? [
            {
              id: 'change',
              name: 'Ask for a change',
              help: 'An agent edits this file only. You say what, and where it works.',
              tone: 'change',
              icon: 'change',
              sprocket: true,
              off: changeOffer.off,
              run: () => askChange(pr, false, { file: f.path }),
            } satisfies DropTarget,
          ]
        : []),
      ...(ready
        ? [
            {
              id: 'explain',
              name: 'Explain this file',
              help: 'What changed in it, and why it matters',
              tone: 'agents',
              icon: 'explain',
              sprocket: true,
              run: () => explain({ kind: 'file', path: f.path }),
            } satisfies DropTarget,
          ]
        : []),
      {
        id: 'comment',
        name: 'Comment on the file',
        help: 'A comment on the whole file, published with your review',
        tone: 'review',
        icon: 'comment',
        off: prOpen ? undefined : 'This pull request is closed',
        run: () => commentOnFile(f.path),
      },
      isViewed(f)
        ? { id: 'viewed', name: 'Mark as not viewed', help: 'Its diff unfolds again', tone: 'plain', icon: 'viewed', run: () => setViewed.mutate({ file: f, on: false }) }
        : { id: 'viewed', name: 'Mark as viewed', help: 'Tick it off and fold it in the diff', tone: 'plain', icon: 'viewed', run: () => setViewed.mutate({ file: f, on: true }) },
    ],
  })

  const totalLines = useMemo(() => list.reduce((n, f) => n + (diffs.get(f.path)?.length ?? 0), 0), [list, diffs])
  const heavy = list.length > MANY_FILES || totalLines > MANY_LINES
  const isCollapsed = (f: PrFile) => collapsed[f.path] ?? (isViewed(f) || heavy || (diffs.get(f.path)?.length ?? 0) > LONG_DIFF)
  const anyOpen = list.some((f) => !isCollapsed(f))
  const blockId = (f: PrFile) => `file-${indexes.get(f.path)}`

  const scrollTo = (file: PrFile, place: string | null) => {
    // After the file is shown and unfolded
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const block = diffMode === 'all' ? document.getElementById(blockId(file)) : area.current
        const row = place ? block?.querySelector(`[data-place="${place}"]`) : null
        ;(row ?? block)?.scrollIntoView({ behavior: 'smooth', block: row ? 'center' : 'start' })
      }),
    )
  }

  const open = (file: PrFile, place: string | null = null) => {
    setCurrent(file.path)
    setCollapsed((c) => ({ ...c, [file.path]: false }))
    if (diffMode === 'all' || place) scrollTo(file, place)
  }

  // "Show in the diff" from a finding, a thread or a draft: the file is picked and unfolded as the focus arrives, then
  // its line is scrolled to once it is on screen
  const [handled, setHandled] = useState<typeof focus>(null)
  if (focus && focus !== handled && list.length > 0) {
    setHandled(focus)
    setCurrent(focus.path)
    setCollapsed((c) => ({ ...c, [focus.path]: false }))
  }
  useEffect(() => {
    if (!focus || list.length === 0) return
    const file = list.find((f) => f.path === focus.path)
    if (file) scrollTo(file, focus.line ? `${focus.side}:${focus.line}` : null)
    clearFocus()
    // `scrollTo` reads the current layout; the focus is handled once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, list])

  const diffOf = (file: PrFile) => (
    <DiffView
      id={id}
      kind={kind}
      file={file}
      files={list}
      rows={diffs.get(file.path) ?? []}
      findings={shown}
      draftedFindings={draftedFindings}
      threads={pr.threads}
      drafts={myDrafts}
      answers={answers.get(file.path) ?? noAnswers}
      open={pr.state === 'OPEN'}
      ready={ready}
      selection={selection?.path === file.path ? selection : null}
      text={selection?.path === file.path ? text : ''}
      onSelect={select}
      onText={setText}
    />
  )

  const one = list.find((f) => f.path === path)

  return (
    <section aria-labelledby="files" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="files" className="text-sm font-semibold">
          Files · {list.length || pr.changedFiles} changed{' '}
          <span className="font-normal">
            <span className="text-[var(--add-fg)]">+{list.reduce((n, f) => n + f.additions, 0)}</span>{' '}
            <span className="text-[var(--del-fg)]">−{list.reduce((n, f) => n + f.deletions, 0)}</span>
          </span>
        </h2>
        <div role="radiogroup" aria-label="Show changes" className="flex rounded-md bg-muted p-0.5">
          {(['one', 'all'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={diffMode === mode}
              onClick={() => setDiffMode(mode)}
              className={cn('rounded px-2.5 py-1 text-xs font-medium text-muted-foreground', diffMode === mode && 'bg-background text-foreground shadow-sm')}
            >
              {mode === 'one' ? 'One file' : 'All files'}
            </button>
          ))}
        </div>
        {diffMode === 'all' && list.length > 0 && (
          <Button size="xs" variant="ghost" onClick={() => setCollapsed(Object.fromEntries(list.map((f) => [f.path, anyOpen])))}>
            {anyOpen ? 'Collapse all' : 'Expand all'}
          </Button>
        )}
        {list.length > 0 && (
          <span className="ml-auto text-xs text-muted-foreground">
            {viewedCount} of {list.length} viewed
          </span>
        )}
      </div>
      {files.isPending ? (
        <Spinner className="m-4 size-6" />
      ) : files.error ? (
        <p className="py-3 text-sm text-muted-foreground">{messageOf(files.error)}</p>
      ) : (
        <div className="flex items-start">
          <ul
            aria-label="Changed files"
            style={{ width: fileW }}
            className="sticky top-0 max-h-[calc(100cqh-2.5rem)] shrink-0 overflow-y-auto rounded-[14px] bg-muted p-1"
          >
            {list.map((f) => (
              <li key={f.path} {...dragSource(() => fileDrag(f), f.path)} className={cn(dragged === `file:${f.path}` && 'opacity-45')}>
                <button
                  type="button"
                  aria-current={f.path === path ? 'true' : undefined}
                  onClick={() => open(f)}
                  title={f.previousPath ? `${f.previousPath} → ${f.path}` : f.path}
                  className={cn('flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-accent/60', f.path === path && 'bg-accent')}
                >
                  <span
                    role="img"
                    aria-label={isViewed(f) ? 'Viewed' : 'Not viewed'}
                    className={cn('size-2 shrink-0 rounded-sm', isViewed(f) ? 'bg-[var(--ok)]' : 'border-[1.5px] border-muted-foreground/60')}
                  />
                  <span className="min-w-0 flex-1 truncate font-mono">{f.path}</span>
                  <ThreadCount count={openThreads.get(f.path) ?? 0} />
                  {marked.has(f.path) && <span role="img" aria-label="Has comments or findings" className="size-1.5 shrink-0 rounded-full bg-[var(--brand)]" />}
                  <Stat file={f} />
                </button>
              </li>
            ))}
          </ul>
          <Resizer panel="fileW" dir={1} label="Resize file list" quiet />
          <div ref={area} className="flex min-w-0 flex-1 flex-col gap-3 pl-2">
            {diffMode === 'one' && one && (
              <div className="overflow-hidden rounded-[14px] bg-muted">
                <div className="flex items-center gap-3 border-b px-3 py-1.5">
                  <span {...dragSource(() => fileDrag(one), one.path)} title="Drag to ask for a change, explain, comment or mark it viewed" className="min-w-0 flex-1 cursor-grab truncate font-mono text-[length:var(--code-size)] active:cursor-grabbing">
                    {one.path}
                  </span>
                  {sourceSwitch(one)}
                  <ThreadCount count={openThreads.get(one.path) ?? 0} />
                  {pr.state === 'OPEN' && (
                    <Button size="icon-xs" variant="ghost" title="Comment on the whole file" aria-label={`Comment on ${one.path}`} onClick={() => commentOnFile(one.path)}>
                      <MessageSquarePlus />
                    </Button>
                  )}
                  {ready && (
                    <Button size="xs" variant="ghost" onClick={() => explain({ kind: 'file', path: one.path })}>
                      <MessageCircleQuestion /> Explain this file
                    </Button>
                  )}
                  <ViewedBox viewed={isViewed(one)} onChange={(on) => setViewed.mutate({ file: one, on })} label={`${one.path} viewed`} />
                </div>
                <FileComments id={id} path={one.path} drafts={myDrafts} composing={fileComment === one.path} onClose={() => commentOnFile(null)} />
                {isRendered(one) ? <MarkdownDiff rows={diffs.get(one.path) ?? []} /> : diffOf(one)}
              </div>
            )}
            {diffMode === 'all' &&
              list.map((f) => {
                const folded = isCollapsed(f)
                return (
                  <div key={f.path} id={blockId(f)} className="file-block overflow-hidden rounded-[14px] bg-muted">
                    <div className={cn('flex items-center gap-3 px-2 py-1.5', !folded && 'border-b')}>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-expanded={!folded}
                        aria-label={`${folded ? 'Expand' : 'Collapse'} ${f.path}`}
                        onClick={() => setCollapsed((c) => ({ ...c, [f.path]: !folded }))}
                      >
                        {folded ? <ChevronRight /> : <ChevronDown />}
                      </Button>
                      <span {...dragSource(() => fileDrag(f), f.path)} title="Drag to ask for a change, explain, comment or mark it viewed" className="min-w-0 flex-1 cursor-grab truncate font-mono text-[length:var(--code-size)] active:cursor-grabbing">
                        {f.path}
                      </span>
                      {sourceSwitch(f)}
                      <ThreadCount count={openThreads.get(f.path) ?? 0} />
                      {marked.has(f.path) && <span role="img" aria-label="Has comments or findings" className="size-1.5 shrink-0 rounded-full bg-[var(--brand)]" />}
                      <Stat file={f} />
                      {pr.state === 'OPEN' && (
                        <Button size="icon-xs" variant="ghost" title="Comment on the whole file" aria-label={`Comment on ${f.path}`} onClick={() => commentOnFile(f.path)}>
                          <MessageSquarePlus />
                        </Button>
                      )}
                      {ready && (
                        <Button size="icon-xs" variant="ghost" title="Explain this file" aria-label={`Explain ${f.path}`} onClick={() => explain({ kind: 'file', path: f.path })}>
                          <MessageCircleQuestion />
                        </Button>
                      )}
                      <ViewedBox viewed={isViewed(f)} onChange={(on) => setViewed.mutate({ file: f, on })} label={`${f.path} viewed`} />
                    </div>
                    <FileComments id={id} path={f.path} drafts={myDrafts} composing={fileComment === f.path} onClose={() => commentOnFile(null)} />
                    {!folded && (isRendered(f) ? <MarkdownDiff rows={diffs.get(f.path) ?? []} /> : diffOf(f))}
                  </div>
                )
              })}
            {setViewed.error && <p className="text-xs text-[var(--sev-high)]">{messageOf(setViewed.error)}</p>}
          </div>
        </div>
      )}
    </section>
  )
}
