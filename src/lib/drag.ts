// What can be dragged, and where it can be dropped.
import type { PrId, PrSummary } from './api'

/** A target's colour: agents (Sprocket), review, approve, request changes, or none in particular */
export type Tone = 'agents' | 'review' | 'approve' | 'changes' | 'plain'

/** A place to drop what is dragged. `off` says why it can't be used now: it is then shown, dimmed, with that reason. */
export interface DropTarget {
  id: string
  /** The heading it goes under */
  group: string
  name: string
  help: string
  tone: Tone
  off?: string
  run: () => void
}

/**
 * What is being dragged: a pull request from the list (its targets depend on what Sprocket offers, read while it is
 * dragged), or an item of the open pull request (a finding, a file), whose targets come from where it was picked up,
 * so a drop does exactly what the buttons there do.
 */
export type Dragged = { kind: 'pr'; pr: PrSummary } | { kind: 'item'; key: string; title: string; subtitle: string; targets: DropTarget[] }

export function dragKey(dragged: Dragged): string {
  return dragged.kind === 'pr' ? `pr:${keyOf(dragged.pr)}` : dragged.key
}

/** One pull request, as text */
export function keyOf(id: PrId): string {
  return `${id.connector}/${id.repo.toLowerCase()}#${id.number}`
}
