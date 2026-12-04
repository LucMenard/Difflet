// How the window is laid out: the sidebar shown or not, the widths you dragged, one file or all of them in Files, the
// description folded or not.
// Kept in this window's storage, a convenience: the app lays itself out the same without it.
import { create } from 'zustand'

export type DiffMode = 'one' | 'all'
/** What Reviews shows when no pull request is open: the board of lanes, or the list at full width */
export type ClosedView = 'board' | 'list'

interface Layout {
  side: boolean
  sideW: number
  exW: number
  fileW: number
  diffMode: DiffMode
  /** Whether a pull request's description is unfolded in the Overview */
  description: boolean
  closedView: ClosedView
}

/** The widths a panel can take, in pixels */
export const LIMITS = {
  sideW: [260, 560],
  exW: [320, 720],
  fileW: [180, 480],
} as const

const DEFAULTS: Layout = { side: true, sideW: 384, exW: 460, fileW: 260, diffMode: 'one', description: true, closedView: 'board' }
const KEY = 'leafdiff-layout'

function clamp(key: keyof typeof LIMITS, value: unknown): number {
  const [min, max] = LIMITS[key]
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : DEFAULTS[key]
}

function load(): Layout {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (saved && typeof saved === 'object') {
      const s = saved as Partial<Record<keyof Layout, unknown>>
      return {
        side: typeof s.side === 'boolean' ? s.side : DEFAULTS.side,
        sideW: clamp('sideW', s.sideW),
        exW: clamp('exW', s.exW),
        fileW: clamp('fileW', s.fileW),
        diffMode: s.diffMode === 'all' ? 'all' : 'one',
        description: typeof s.description === 'boolean' ? s.description : DEFAULTS.description,
        closedView: s.closedView === 'list' ? 'list' : 'board',
      }
    }
  } catch {
    // unreadable or unavailable: the defaults
  }
  return DEFAULTS
}

function save(layout: Layout) {
  try {
    localStorage.setItem(KEY, JSON.stringify(layout))
  } catch {
    // applies for this session
  }
}

interface LayoutState extends Layout {
  toggleSide: () => void
  /** `keep: false` while dragging: the width is saved once, when the drag ends */
  setWidth: (key: keyof typeof LIMITS, value: number, keep?: boolean) => void
  setDiffMode: (mode: DiffMode) => void
  toggleDescription: () => void
  setClosedView: (view: ClosedView) => void
}

export const useLayout = create<LayoutState>((set, get) => {
  const change = (patch: Partial<Layout>) => {
    set(patch)
    const { side, sideW, exW, fileW, diffMode, description, closedView } = get()
    save({ side, sideW, exW, fileW, diffMode, description, closedView })
  }
  return {
    ...load(),
    toggleSide: () => change({ side: !get().side }),
    setWidth: (key, value, keep = true) => (keep ? change({ [key]: clamp(key, value) }) : set({ [key]: clamp(key, value) })),
    setDiffMode: (diffMode) => change({ diffMode }),
    toggleDescription: () => change({ description: !get().description }),
    setClosedView: (closedView) => change({ closedView }),
  }
})
