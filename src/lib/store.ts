// What the window shows: the pull request picked and its tab, the item being explained, the dialogs.
import { create } from 'zustand'
import type { PrId, Verdict } from './api'
import type { Side } from './diff'
import type { Item } from './items'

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
  settingsOpen: boolean
  settingsSection: 'accounts' | 'repositories' | 'reviews' | 'appearance'
  pick: (picked: Picked) => void
  unpick: () => void
  setTab: (tab: PrTab) => void
  /** Opens the Files tab on a file's line */
  showInDiff: (path: string, line: number | null, side?: Side) => void
  clearFocus: () => void
  explain: (item: Item | null) => void
  openSubmit: (verdict: Verdict | null) => void
  setPalette: (open: boolean) => void
  openSettings: (section?: AppState['settingsSection']) => void
  closeSettings: () => void
}

export const useApp = create<AppState>((set) => ({
  picked: null,
  tab: 'overview',
  focus: null,
  explaining: null,
  submitting: null,
  paletteOpen: false,
  settingsOpen: false,
  settingsSection: 'accounts',
  pick: (picked) => set({ picked, explaining: null, tab: 'overview', focus: null, submitting: null }),
  unpick: () => set({ picked: null, explaining: null, focus: null, submitting: null }),
  setTab: (tab) => set({ tab }),
  showInDiff: (path, line, side = 'new') => set({ tab: 'files', focus: { path, line, side } }),
  clearFocus: () => set({ focus: null }),
  explain: (explaining) => set({ explaining }),
  openSubmit: (submitting) => set({ submitting }),
  setPalette: (paletteOpen) => set({ paletteOpen }),
  openSettings: (section) => set((s) => ({ settingsOpen: true, settingsSection: section ?? s.settingsSection, paletteOpen: false })),
  closeSettings: () => set({ settingsOpen: false }),
}))
