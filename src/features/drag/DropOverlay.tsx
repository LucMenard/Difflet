import { useEffect, useState, type DragEvent } from 'react'
import { numberMark } from '@/features/list/PrList'
import type { PrSummary } from '@/lib/api'
import { keyOf, type Dragged, type DropTarget, type Tone } from '@/lib/drag'
import { openLink } from '@/lib/links'
import { reviewWorkflows, useConnectors, useSprocketReady, useWorkflows } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { VERDICTS, verdictsFor } from '@/lib/verdicts'

/** Not shown for a drag this short: a slip of the mouse on a click */
const DELAY_MS = 150

const TONES: Record<Tone, { glow: string; tint: string }> = {
  agents: { glow: 'var(--zone-agents)', tint: 'var(--zone-agents-tint)' },
  review: { glow: 'var(--zone-assign)', tint: 'var(--zone-assign-tint)' },
  approve: { glow: 'var(--zone-approve)', tint: 'var(--zone-approve-tint)' },
  changes: { glow: 'var(--zone-unassign)', tint: 'var(--zone-unassign-tint)' },
  plain: { glow: 'var(--zone-plain)', tint: 'var(--zone-plain-tint)' },
}

interface Group {
  label: string
  tone: Tone
  targets: DropTarget[]
  /** Said in place of targets: still asking, or nothing to offer */
  note?: string
}

/** A place to drop on: lit while the dragged thing is over it */
function Target({ target, on, setHover, onDrop }: { target: DropTarget; on: boolean; setHover: (id: string | null) => void; onDrop: () => void }) {
  const colors = TONES[target.tone]
  const off = !!target.off
  const over = (e: DragEvent) => {
    e.preventDefault() // makes it a valid drop target
    e.dataTransfer.dropEffect = 'move'
    if (!on) setHover(target.id)
  }
  return (
    <div
      data-target={target.id}
      aria-disabled={off || undefined}
      onDragOver={off ? undefined : over}
      onDragLeave={off ? undefined : () => on && setHover(null)}
      onDrop={
        off
          ? undefined
          : (e) => {
              e.preventDefault()
              onDrop()
            }
      }
      className={cn(
        'box-border flex min-h-[4.75rem] min-w-0 flex-col justify-center gap-1 rounded-xl border px-3.5 py-2.5 transition-[background,border-color,box-shadow,transform] duration-200',
        off && 'border-dashed opacity-50',
      )}
      style={{
        background: on ? colors.tint : 'var(--overlay-surface)',
        borderColor: on ? colors.glow : 'var(--overlay-line-soft)',
        boxShadow: on ? `0 0 0 1px ${colors.glow}, 0 0 32px color-mix(in oklab, ${colors.glow} 33%, transparent)` : 'none',
        transform: on ? 'scale(1.03)' : 'none',
      }}
    >
      {/* No pointer events on the content, or hovering it fires dragleave on the target */}
      <span className="pointer-events-none flex min-w-0 items-center gap-2 text-[0.8125rem] font-semibold uppercase">
        <span className="size-2.5 shrink-0 rounded-full" style={{ background: colors.glow }} />
        <span className="truncate">{target.name}</span>
      </span>
      <span className="pointer-events-none line-clamp-2 text-xs leading-snug text-overlay-muted">{target.off ?? target.help}</span>
    </div>
  )
}

/** What a pull request can be dropped on: Sprocket's review workflows, then what you can do with it yourself */
function usePrGroups(pr: PrSummary | null): Group[] {
  const ready = useSprocketReady()
  const workflows = useWorkflows(ready && !!pr)
  const connectors = useConnectors()
  if (!pr) return []
  const id = { connector: pr.connector, repo: pr.repo, number: pr.number }
  const kind = connectors.data?.find((c) => c.id === pr.connector)?.kind
  const gitlab = kind === 'gitlab'
  const what = gitlab ? 'merge request' : 'pull request'
  const closed = pr.state === 'open' ? undefined : `This ${what} is ${pr.state}`
  // Shows the pull request, without leaving the tab you are on when it is already the one open
  const show = () => {
    const app = useApp.getState()
    if (!app.picked || keyOf(app.picked) !== keyOf(id)) app.pick(id)
  }
  const groups: Group[] = []
  // Everything Sprocket offers is left out when it is away
  if (ready) {
    // The workflows that review: one that runs what it is asked is Fix's
    const offered = reviewWorkflows(workflows.data)
    const targets: DropTarget[] = offered.map((w) => ({
      id: `workflow:${w.id}`,
      group: 'Review with Sprocket',
      name: w.name,
      help: w.description ?? 'Its agents review the code and report findings',
      tone: 'agents',
      off: closed,
      run: () => {
        show()
        useApp.getState().requestReview(id, w.id)
      },
    }))
    targets.push({
      id: 'explain',
      group: 'Review with Sprocket',
      name: `Explain this ${what}`,
      help: 'Ask an agent about it as a whole',
      tone: 'agents',
      run: () => {
        show()
        useApp.getState().explain({ kind: 'pr' })
      },
    })
    const note = workflows.isPending
      ? 'Asking Sprocket for its workflows…'
      : workflows.error
        ? "Sprocket's workflows couldn't be read"
        : offered.length === 0
          ? `Sprocket offers no workflow for ${what}s: turn on "Offer it on pull requests" on a workflow's Start node`
          : undefined
    groups.push({ label: 'Review with Sprocket', tone: 'agents', targets, note })
  }
  const tones: Record<string, Tone> = { comment: 'review', approve: 'approve', requestChanges: 'changes' }
  groups.push({
    label: gitlab ? 'Merge request' : 'Pull request',
    tone: 'review',
    targets: [
      ...verdictsFor(gitlab).map(
        (v): DropTarget => ({
          id: `verdict:${v}`,
          group: 'Pull request',
          name: `${VERDICTS[v]}…`,
          help: 'Opens your review, to read over before it is sent',
          tone: tones[v],
          // Which decisions its host takes isn't known before its account is read
          off: closed ?? (kind ? undefined : 'Still reading your accounts'),
          run: () => {
            show()
            useApp.getState().openSubmit(v)
          },
        }),
      ),
      { id: 'browser', group: 'Pull request', name: 'Open in the browser', help: `On ${hostOf(pr.url)}`, tone: 'plain', run: () => openLink(pr.url) },
    ],
  })
  return groups
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return 'its host'
  }
}

/** The targets of an item, under their headings, in the order they were given */
function groupsOf(targets: DropTarget[]): Group[] {
  const groups: Group[] = []
  for (const t of targets) {
    const group = groups.find((g) => g.label === t.group)
    if (group) group.targets.push(t)
    else groups.push({ label: t.group, tone: t.tone, targets: [t] })
  }
  return groups
}

function Shown({ drag }: { drag: Dragged }) {
  const endDrag = useApp((s) => s.endDrag)
  const [hover, setHover] = useState<string | null>(null)
  const prGroups = usePrGroups(drag.kind === 'pr' ? drag.pr : null)
  // What Sprocket offers goes as soon as it is away, even in the middle of a drag
  const ready = useSprocketReady()
  const groups = drag.kind === 'pr' ? prGroups : groupsOf(drag.targets.filter((t) => ready || t.tone !== 'agents'))
  const title = drag.kind === 'pr' ? `${drag.pr.repo}${numberMark(drag.pr.url, drag.pr.number)}` : drag.title
  const subtitle = drag.kind === 'pr' ? drag.pr.title : drag.subtitle
  return (
    <div
      role="region"
      aria-label="Where to drop it"
      // A press can't happen during a drag: one that does means the drag ended without telling us
      onMouseDown={endDrag}
      className="fade absolute inset-0 z-20 flex flex-col rounded-[22px] gap-3.5 overflow-auto bg-overlay p-4 text-overlay-fg backdrop-blur-sm"
    >
      <div className="flex flex-col items-center gap-1 pt-2 text-center">
        <div className="max-w-full truncate text-lg font-bold">Drop {title} on…</div>
        <div className="max-w-xl truncate text-[0.8125rem] text-overlay-muted">{subtitle}</div>
      </div>
      {groups.map((g) => (
        <div key={g.label} className="mx-auto flex w-full max-w-4xl flex-col gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-overlay-muted uppercase">
            <span className="size-2 rounded-full" style={{ background: TONES[g.tone].glow }} />
            {g.label}
          </div>
          {g.note && <p className="text-xs text-overlay-muted">{g.note}</p>}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(12.5rem,1fr))] gap-2.5">
            {g.targets.map((t) => (
              <Target
                key={t.id}
                target={t}
                on={hover === t.id}
                setHover={setHover}
                onDrop={() => {
                  endDrag()
                  t.run()
                }}
              />
            ))}
          </div>
        </div>
      ))}
      <p className="mt-auto text-center text-xs text-overlay-dim">Release anywhere else, or press Esc, to cancel</p>
    </div>
  )
}

/**
 * The dark glass that covers the window while a pull request, a finding or a file is dragged: the places to drop it on.
 * Every target does what a button already does, so nothing here is out of reach of the keyboard.
 */
export function DropOverlay() {
  const drag = useApp((s) => s.drag)
  const endDrag = useApp((s) => s.endDrag)
  // The drag it is open for: none until the drag has lasted a moment
  const [open, setOpen] = useState<Dragged | null>(null)

  useEffect(() => {
    if (!drag) return
    const timer = window.setTimeout(() => setOpen(drag), DELAY_MS)
    // The row or the grip can be gone before the drag ends (a list read again): the window hears it too
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && endDrag()
    window.addEventListener('keydown', onKey)
    window.addEventListener('dragend', endDrag)
    window.addEventListener('drop', endDrag)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('dragend', endDrag)
      window.removeEventListener('drop', endDrag)
    }
  }, [drag, endDrag])

  if (!drag || open !== drag) return null
  return <Shown drag={drag} />
}
