import {
  Check,
  ExternalLink,
  EyeOff,
  ListFilter,
  MessageCircleQuestion,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Play,
  Quote,
  Reply,
  Send,
  Undo2,
  UserPlus,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useMemo, useState, type DragEvent } from 'react'
import { numberMark } from '@/features/list/PrList'
import type { PrSummary } from '@/lib/api'
import { keyOf, shownTargets, type DropIcon, type Dragged, type DropTarget, type Tone } from '@/lib/drag'
import { reviewWorkflows, useConnectors, useLocalFacts, useSettings, useSprocketReady, useWorkflows } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'

/** Not shown for a drag this short: a slip of the mouse on a click */
const DELAY_MS = 150

/** The theme's tones, as on the canvas: they hold in light and dark */
const TONES: Record<Tone, string> = {
  agents: 'var(--t-r)',
  change: 'var(--t-w)',
  review: 'var(--t-d)',
  approve: 'var(--t-p)',
  plain: 'var(--t-n)',
}

const ICONS: Record<DropIcon, LucideIcon> = {
  change: Pencil,
  explain: MessageCircleQuestion,
  fix: Wrench,
  post: MessageSquarePlus,
  dismiss: EyeOff,
  restore: Undo2,
  reply: Reply,
  browser: ExternalLink,
  viewed: Check,
  comment: MessageSquare,
  review: Play,
  reviewers: UserPlus,
  publish: Send,
  status: ListFilter,
  quote: Quote,
}

/** A place to drop on: lit in its colour while the dragged thing is over it */
function Target({ target, on, setHover, onDrop }: { target: DropTarget; on: boolean; setHover: (id: string | null) => void; onDrop: () => void }) {
  const tone = TONES[target.tone]
  const Icon = ICONS[target.icon]
  const off = !!target.off
  const over = (e: DragEvent) => {
    if (target.hover) {
      // Shows what is behind it at once: the drop is on that, not here
      target.hover()
      return
    }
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
        'box-border flex min-h-[9.375rem] min-w-0 flex-col items-start justify-center gap-1.5 rounded-[18px] px-5 py-4 text-left transition-[background,box-shadow,transform] duration-200',
        off && 'opacity-50',
      )}
      style={{
        background: on ? `color-mix(in srgb, ${tone} 16%, var(--muted))` : 'var(--muted)',
        boxShadow: on ? `inset 0 0 0 2px ${tone}` : 'inset 0 0 0 1px var(--line)',
        transform: on ? 'scale(1.015)' : 'none',
      }}
    >
      {/* No pointer events on the content, or hovering it fires dragleave on the target */}
      <Icon className="pointer-events-none size-[1.375rem]" style={{ color: tone }} strokeWidth={1.8} aria-hidden />
      <span className="pointer-events-none text-[0.9375rem] font-semibold">{target.name}</span>
      <span className="pointer-events-none line-clamp-3 text-[0.8125rem] leading-normal text-muted-foreground">{target.off ?? target.help}</span>
    </div>
  )
}

/**
 * What a pull request can be dropped on: a review by Sprocket, a review asked of people, a change asked of an agent,
 * and your review to publish when you drafted one, or else your status to set.
 */
function usePrTargets(pr: PrSummary | null): DropTarget[] {
  const ready = useSprocketReady()
  const workflows = useWorkflows(ready && !!pr)
  const settings = useSettings()
  const connectors = useConnectors()
  const asked = useMemo(() => (pr ? [{ connector: pr.connector, repo: pr.repo, number: pr.number }] : []), [pr])
  const facts = useLocalFacts(asked, !!pr && pr.state === 'open')
  if (!pr) return []
  const id = { connector: pr.connector, repo: pr.repo, number: pr.number }
  const gitlab = connectors.data?.find((c) => c.id === pr.connector)?.kind === 'gitlab' || pr.url.includes('/merge_requests/')
  const what = gitlab ? 'merge request' : 'pull request'
  const host = gitlab ? 'GitLab' : 'GitHub'
  const closed = pr.state === 'open' ? undefined : `This ${what} is ${pr.state}`
  // Shows the pull request, without leaving the tab you are on when it is already the one open
  const show = () => {
    const app = useApp.getState()
    if (!app.picked || keyOf(app.picked) !== keyOf(id)) app.pick(id)
  }
  const offered = reviewWorkflows(workflows.data)
  const workflow = offered.find((w) => w.id === settings.data?.reviewWorkflow) ?? offered[0]
  const drafts = facts[`${pr.connector}/${pr.repo}#${pr.number}`]?.drafts ?? 0
  const last: DropTarget =
    drafts > 0 && !closed
      ? {
          id: 'publish',
          name: 'Publish the review',
          help: `Send your ${drafts === 1 ? 'comment' : `${drafts} comments`} and your verdict to ${host}: you read it over first`,
          tone: 'approve',
          icon: 'publish',
          run: () => {
            show()
            useApp.getState().openSubmit('comment')
          },
        }
      : {
          id: 'status',
          name: 'Set the status',
          help: 'Choose its status by hand, or go back to automatic',
          tone: 'plain',
          icon: 'status',
          off: closed,
          run: () => {
            show()
            useApp.getState().openStatusMenu(id)
          },
        }
  return [
    {
      id: 'review',
      name: 'Review with Sprocket',
      help: workflow ? `Starts ${workflow.name}: its findings land in Overview` : 'Its agents review the code and report findings',
      tone: 'agents',
      icon: 'review',
      sprocket: true,
      off:
        closed ??
        (workflows.isPending
          ? 'Asking Sprocket for its workflows…'
          : workflows.error
            ? "Sprocket's workflows couldn't be read"
            : workflow
              ? undefined
              : `Sprocket offers no workflow for ${what}s: turn on "Offer it on pull requests" on a workflow's Start node`),
      run: () => {
        if (!workflow) return
        show()
        useApp.getState().requestReview(id, workflow.id)
      },
    },
    {
      id: 'reviewers',
      name: 'Request a review',
      help: 'Hold it here to pick a group, a favourite or someone else',
      tone: 'review',
      icon: 'reviewers',
      off: closed,
      hover: () => useApp.getState().openReviewers(id, true),
      run: () => useApp.getState().openReviewers(id),
    },
    {
      id: 'change',
      name: 'Ask for a change',
      help: 'An agent edits it, on this computer or on the branch',
      tone: 'change',
      icon: 'change',
      sprocket: true,
      off: closed,
      run: () => {
        show()
        useApp.getState().askChange(id)
      },
    },
    last,
  ]
}

function Shown({ drag }: { drag: Dragged }) {
  const endDrag = useApp((s) => s.endDrag)
  const [hover, setHover] = useState<string | null>(null)
  const prTargets = usePrTargets(drag.kind === 'pr' ? drag.pr : null)
  // What Sprocket offers goes as soon as it is away, even in the middle of a drag
  const ready = useSprocketReady()
  const targets = shownTargets(drag.kind === 'pr' ? prTargets : drag.targets, ready)
  const title = drag.kind === 'pr' ? `${drag.pr.repo}${numberMark(drag.pr.url, drag.pr.number)} ${drag.pr.title}` : drag.title
  const cancelOn = hover === 'cancel'
  return (
    <div
      role="region"
      aria-label="Where to drop it"
      // A press can't happen during a drag: one that does means the drag ended without telling us
      onMouseDown={endDrag}
      className="fade absolute inset-0 z-20 flex flex-col gap-3.5 overflow-auto rounded-[22px] bg-[color-mix(in_srgb,var(--card)_88%,transparent)] p-[1.375rem] backdrop-blur-[6px]"
    >
      <div className="flex items-center gap-3">
        <span className="pop flex min-w-0 max-w-[60%] -rotate-[1.5deg] items-center gap-2.5 rounded-[12px] bg-muted px-3.5 py-2.5 text-[0.8125rem] font-semibold shadow-float">
          <span className="size-2.5 shrink-0 rounded-full" style={{ background: TONES[targets[0]?.tone ?? 'plain'] }} aria-hidden />
          <span className="truncate">{title}</span>
        </span>
        <span className="min-w-0 flex-1 text-[0.8125rem] text-muted-foreground">Drop it on an action, or on Cancel in the middle</span>
        <button type="button" onClick={endDrag} className="h-8 rounded-[9px] px-3 text-[0.8125rem] font-medium whitespace-nowrap text-muted-foreground hover:bg-accent">
          Cancel
        </button>
      </div>
      <div className="flex flex-1 items-center justify-center">
        <div className="relative grid w-full max-w-[43.75rem] grid-cols-2 gap-[4.75rem]">
          {targets.map((t) => (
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
          <div
            data-target="cancel"
            onDragOver={(e) => {
              e.preventDefault()
              if (!cancelOn) setHover('cancel')
            }}
            onDragLeave={() => cancelOn && setHover(null)}
            onDrop={(e) => {
              e.preventDefault()
              endDrag()
            }}
            className="absolute top-1/2 left-1/2 flex size-[7.25rem] -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center gap-1 rounded-full bg-card shadow-float transition-[box-shadow,transform] duration-200"
            style={{
              color: cancelOn ? 'var(--foreground)' : 'var(--muted-foreground)',
              boxShadow: cancelOn ? '0 0 0 2px var(--foreground), var(--shadow)' : '0 0 0 1.5px var(--line), var(--shadow)',
              scale: cancelOn ? '1.06' : '1',
            }}
          >
            <X className="pointer-events-none size-5" aria-hidden />
            <span className="pointer-events-none text-xs font-semibold">Cancel</span>
          </div>
        </div>
      </div>
      <p className="text-center text-xs text-muted-foreground">Release anywhere else, or press Esc, to cancel</p>
    </div>
  )
}

/**
 * The glass over the pull request (or over the board, when none is open) while something is dragged: up to four
 * actions around a round Cancel. The list stays in view. Every action is also a button or a command, so nothing here
 * is out of reach of the keyboard. While the people to ask for a review show, they take its place.
 */
export function DropOverlay() {
  const drag = useApp((s) => s.drag)
  const endDrag = useApp((s) => s.endDrag)
  const choosingPeople = useApp((s) => !!s.reviewersFor?.byDrag)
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

  if (!drag || open !== drag || choosingPeople) return null
  return <Shown drag={drag} />
}
