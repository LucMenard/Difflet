// What the window shows: the pull request picked and its tab, the item being explained, the dialogs.
import { create } from 'zustand'
import type { PrId, Verdict } from './api'
import type { Side } from './diff'
import { keyOf, type Dragged } from './drag'
import type { Item } from './items'

/**
 * How long a review asked by a drop stays good: the time for the pull request to load. Past it the drop is forgotten,
 * so a pull request that loads late (its host was slow, Sprocket came back) never starts a review on its own.
 */
const REVIEW_REQUEST_MS = 20_000

export type Picked = PrId
export type PrTab = 'overview' | 'files'

/** A place in the diff to bring into view */
export interface Focus {
  path: string
  line: number | null
  side: Side
}

interface AppState {
  picked: Picked | null
  tab: PrTab
  /** Where the Files tab should scroll to next */
  focus: Focus | null
  explaining: Item | null
  /** The submit dialog, open on this verdict */
  submitting: Verdict | null
  paletteOpen: boolean
  /** What is being dragged, while the drop overlay shows */
  drag: Dragged | null
  /** A review asked by dropping a pull request on a workflow: the review button of that pull request takes it */
  reviewRequest: { key: string; workflow: string; at: number } | null
  /** The pull request a fix is being started on, from whichever card: no other starts there meanwhile */
  fixStarting: string | null
  /** The fix just pushed on the pull request shown: said until closed, or until you leave it */
  fixPushed: { key: string; sha: string; branch: string } | null
  /** The Ask for a change dialog, open on that pull request; `again`: another change on the one waiting */
  askingChange: { key: string; again: boolean } | null
  /** The file open in the Files tab, which a change can be kept to */
  viewingFile: string | null
  settingsOpen: boolean
  settingsSection: 'accounts' | 'repositories' | 'reviews' | 'reviewers' | 'appearance' | 'colours' | 'updates'
  pick: (picked: Picked) => void
  unpick: () => void
  setTab: (tab: PrTab) => void
  /** Opens the Files tab on a file's line */
  showInDiff: (path: string, line: number | null, side?: Side) => void
  clearFocus: () => void
  explain: (item: Item | null) => void
  openSubmit: (verdict: Verdict | null) => void
  setPalette: (open: boolean) => void
  startDrag: (dragged: Dragged) => void
  endDrag: () => void
  requestReview: (id: PrId, workflow: string) => void
  /** The workflow asked for this pull request, if any: given once, so the review starts once */
  takeReview: (id: PrId) => string | null
  setFixStarting: (id: PrId | null) => void
  setFixPushed: (pushed: { id: PrId; sha: string; branch: string } | null) => void
  askChange: (id: PrId | null, again?: boolean) => void
  setViewingFile: (path: string | null) => void
  openSettings: (section?: AppState['settingsSection']) => void
  closeSettings: () => void
}

export const useApp = create<AppState>((set, get) => ({
  picked: null,
  tab: 'overview',
  focus: null,
  explaining: null,
  submitting: null,
  paletteOpen: false,
  drag: null,
  reviewRequest: null,
  fixStarting: null,
  fixPushed: null,
  askingChange: null,
  viewingFile: null,
  settingsOpen: false,
  settingsSection: 'accounts',
  // A review asked for another pull request is forgotten: it must not start when you come back to it
  pick: (picked) => set({ picked, explaining: null, tab: 'overview', focus: null, submitting: null, reviewRequest: null, fixPushed: null, askingChange: null, viewingFile: null }),
  unpick: () => set({ picked: null, explaining: null, focus: null, submitting: null, reviewRequest: null, fixPushed: null, askingChange: null, viewingFile: null }),
  setTab: (tab) => set({ tab }),
  showInDiff: (path, line, side = 'new') => set({ tab: 'files', focus: { path, line, side } }),
  clearFocus: () => set({ focus: null }),
  explain: (explaining) => set({ explaining }),
  openSubmit: (submitting) => set({ submitting }),
  setPalette: (paletteOpen) => set({ paletteOpen }),
  startDrag: (drag) => set({ drag }),
  endDrag: () => set((s) => (s.drag ? { drag: null } : s)),
  requestReview: (id, workflow) => set({ reviewRequest: { key: keyOf(id), workflow, at: Date.now() } }),
  takeReview: (id) => {
    const request = get().reviewRequest
    if (!request || request.key !== keyOf(id)) return null
    set({ reviewRequest: null })
    return Date.now() - request.at <= REVIEW_REQUEST_MS ? request.workflow : null
  },
  setFixStarting: (id) => set({ fixStarting: id ? keyOf(id) : null }),
  setFixPushed: (pushed) => set({ fixPushed: pushed ? { key: keyOf(pushed.id), sha: pushed.sha, branch: pushed.branch } : null }),
  askChange: (id, again = false) => set({ askingChange: id ? { key: keyOf(id), again } : null, paletteOpen: false }),
  setViewingFile: (viewingFile) => set((s) => (s.viewingFile === viewingFile ? s : { viewingFile })),
  openSettings: (section) => set((s) => ({ settingsOpen: true, settingsSection: section ?? s.settingsSection, paletteOpen: false })),
  closeSettings: () => set({ settingsOpen: false }),
}))
