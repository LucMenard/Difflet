// The decisions a review can carry, by host.
import type { Verdict } from './api'

export const VERDICTS: Record<Verdict, string> = {
  comment: 'Comment',
  approve: 'Approve',
  requestChanges: 'Request changes',
}

/** GitLab has no "request changes": a merge request is approved or commented */
export function verdictsFor(gitlab: boolean): Verdict[] {
  return gitlab ? ['comment', 'approve'] : ['comment', 'approve', 'requestChanges']
}
