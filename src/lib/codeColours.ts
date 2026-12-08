// The Code colours settings: kept in this window's storage, like the theme (a convenience; nothing breaks without it).
import { useSyncExternalStore } from 'react'
import { languageById, normalizeExtension } from './syntax.ts'

export interface CodeColours {
  /** Off: added lines green and removed lines red, nothing else */
  on: boolean
  soft: boolean
  /** Markdown files open rendered; each can switch back to Source */
  renderMarkdown: boolean
  /** Your own extensions, each to one of the languages: `{ "j2": "yaml" }` */
  extensions: Record<string, string>
}

const KEY = 'leafdiff-code-colours'
const DEFAULTS: CodeColours = { on: true, soft: false, renderMarkdown: false, extensions: {} }
const listeners = new Set<() => void>()

/** Keeps what is well-formed of what was stored, in case it was edited by hand */
export function parseCodeColours(raw: string | null): CodeColours {
  let stored: Record<string, unknown> = {}
  try {
    const value: unknown = raw ? JSON.parse(raw) : {}
    if (value && typeof value === 'object' && !Array.isArray(value)) stored = value as Record<string, unknown>
  } catch {
    // the defaults
  }
  const extensions: Record<string, string> = {}
  const ext = stored.extensions
  if (ext && typeof ext === 'object' && !Array.isArray(ext)) {
    for (const [k, v] of Object.entries(ext)) {
      const name = normalizeExtension(k)
      if (name && typeof v === 'string' && languageById(v)) extensions[name] = v
    }
  }
  const flag = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback)
  return {
    on: flag(stored.on, DEFAULTS.on),
    soft: flag(stored.soft, DEFAULTS.soft),
    renderMarkdown: flag(stored.renderMarkdown, DEFAULTS.renderMarkdown),
    extensions,
  }
}

function read(): CodeColours {
  try {
    return parseCodeColours(localStorage.getItem(KEY))
  } catch {
    return DEFAULTS
  }
}

let current = read()

function apply() {
  document.documentElement.classList.toggle('sx-soft', current.soft)
}

export function initCodeColours() {
  apply()
}

export function setCodeColours(patch: Partial<CodeColours>) {
  current = { ...current, ...patch }
  try {
    localStorage.setItem(KEY, JSON.stringify(current))
  } catch {
    // applies for this session
  }
  apply()
  listeners.forEach((l) => l())
}

export function useCodeColours(): CodeColours {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    () => current,
  )
}
