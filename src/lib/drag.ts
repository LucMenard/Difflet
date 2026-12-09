// What can be dragged, and where it can be dropped.
import type { PrId, PrSummary } from './api'

/** A target's colour: an agent reads (Sprocket), an agent changes the code, your review, publishing, or nothing in particular */
export type Tone = 'agents' | 'change' | 'review' | 'approve' | 'plain'

/** The picture on a target */
export type DropIcon = 'change' | 'explain' | 'fix' | 'post' | 'dismiss' | 'restore' | 'reply' | 'browser' | 'viewed' | 'comment' | 'review' | 'reviewers' | 'publish' | 'status' | 'quote'

/** At most this many targets show around Cancel: every one of them is also a button or a command */
export const MAX_TARGETS = 4

/** A place to drop what is dragged. `off` says why it can't be used now: it is then shown, dimmed, with that reason. */
export interface DropTarget {
  id: string
  name: string
  help: string
  tone: Tone
  icon: DropIcon
  /** Offered by Sprocket: left out while it is away */
  sprocket?: boolean
  off?: string
  /** Being over it does this at once, in place of a drop: shows what to drop on instead (the people to ask) */
  hover?: () => void
  run: () => void
}

/**
 * What is being dragged: a pull request from the list or the board (its targets are worked out while it is dragged),
 * or an item of the open pull request (a finding, a thread, a file, a comment), whose targets come from where it was
 * picked up, so a drop does exactly what the buttons there do.
 */
export type Dragged = { kind: 'pr'; pr: PrSummary } | { kind: 'item'; key: string; title: string; subtitle: string; targets: DropTarget[] }

export function dragKey(dragged: Dragged): string {
  return dragged.kind === 'pr' ? `pr:${keyOf(dragged.pr)}` : dragged.key
}

/** The targets shown: Sprocket's only while it answers, and no more than fit around Cancel */
export function shownTargets(targets: DropTarget[], sprocket: boolean): DropTarget[] {
  return targets.filter((t) => sprocket || !t.sprocket).slice(0, MAX_TARGETS)
}

/** One pull request, as text */
export function keyOf(id: PrId): string {
  return `${id.connector}/${id.repo.toLowerCase()}#${id.number}`
}
