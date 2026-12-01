// What the window shows: the pull request picked, the item being explained, the settings dialog.
import { create } from 'zustand'
import type { Item } from './items'

export interface Picked {
  repo: string
  number: number
}

interface AppState {
  picked: Picked | null
  explaining: Item | null
  settingsOpen: boolean
  settingsSection: 'accounts' | 'repositories' | 'reviews' | 'appearance'
  pick: (picked: Picked) => void
  unpick: () => void
  explain: (item: Item | null) => void
  openSettings: (section?: AppState['settingsSection']) => void
  closeSettings: () => void
}

export const useApp = create<AppState>((set) => ({
  picked: null,
  explaining: null,
  settingsOpen: false,
  settingsSection: 'accounts',
  pick: (picked) => set({ picked, explaining: null }),
  unpick: () => set({ picked: null, explaining: null }),
  explain: (explaining) => set({ explaining }),
  openSettings: (section) => set((s) => ({ settingsOpen: true, settingsSection: section ?? s.settingsSection })),
  closeSettings: () => set({ settingsOpen: false }),
}))
