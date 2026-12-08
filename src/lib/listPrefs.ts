// How you look at the list: the tab, the filters, the order and the repositories folded. Kept in this window's
// storage, a convenience: without it the list shows everything, the most recently updated first.
import { create } from 'zustand'
import type { ListTab } from './api'
import { NO_FILTERS, ORDERS, STANDINGS, type Filters, type Order, type Standing } from './listing'
import { isLocalStatus } from './localStatus'

interface Prefs {
  tab: ListTab
  filters: Filters
  order: Order
  /** Whether the filter panel is unfolded */
  panel: boolean
  /** The repositories whose pull requests are folded away, by `repoKeyOf` */
  folded: string[]
}

const KEY = 'leafdiff-list'
const DEFAULTS: Prefs = { tab: 'review', filters: NO_FILTERS, order: 'updated', panel: false, folded: [] }

/** The most repositories remembered as folded: the latest ones folded are the ones kept */
const MAX_FOLDED = 300

const strings = (v: unknown, most = 100): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, most) : [])

function load(): Prefs {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (saved && typeof saved === 'object') {
      const s = saved as Record<string, unknown>
      const f = (s.filters && typeof s.filters === 'object' ? s.filters : {}) as Record<string, unknown>
      return {
        tab: s.tab === 'mine' || s.tab === 'all' || s.tab === 'done' ? s.tab : 'review',
        order: ORDERS.some((o) => o.id === s.order) ? (s.order as Order) : 'updated',
        panel: s.panel === true,
        folded: strings(s.folded, MAX_FOLDED),
        filters: {
          text: typeof f.text === 'string' ? f.text.slice(0, 200) : '',
          repos: strings(f.repos),
          labels: strings(f.labels),
          authors: strings(f.authors),
          ci: f.ci === 'passing' || f.ci === 'failing' || f.ci === 'running' || f.ci === 'none' ? f.ci : 'any',
          standings: strings(f.standings).filter((s): s is Standing => (STANDINGS as string[]).includes(s)),
          statuses: strings(f.statuses).filter(isLocalStatus),
          hideDrafts: f.hideDrafts === true,
        },
      }
    }
  } catch {
    // unreadable or unavailable: the defaults
  }
  return DEFAULTS
}

interface PrefsState extends Prefs {
  setTab: (tab: ListTab) => void
  setOrder: (order: Order) => void
  setFilters: (patch: Partial<Filters>) => void
  clearFilters: () => void
  togglePanel: () => void
  /** Folds or unfolds these repositories */
  setFolded: (keys: string[], folded: boolean) => void
}

export const useListPrefs = create<PrefsState>((set, get) => {
  const change = (patch: Partial<Prefs>) => {
    set(patch)
    const { tab, filters, order, panel, folded } = get()
    try {
      localStorage.setItem(KEY, JSON.stringify({ tab, filters, order, panel, folded }))
    } catch {
      // applies for this session
    }
  }
  return {
    ...load(),
    setTab: (tab) => change({ tab }),
    setOrder: (order) => change({ order }),
    setFilters: (patch) => change({ filters: { ...get().filters, ...patch } }),
    clearFilters: () => change({ filters: NO_FILTERS }),
    togglePanel: () => change({ panel: !get().panel }),
    setFolded: (keys, folded) => {
      const others = get().folded.filter((key) => !keys.includes(key))
      change({ folded: folded ? [...keys, ...others].slice(0, MAX_FOLDED) : others })
    },
  }
})
