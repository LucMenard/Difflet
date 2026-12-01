// Light, dark, or the system's: kept in this window's storage (a convenience; nothing breaks without it).
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useSyncExternalStore } from 'react'
import { inTauri } from './api'

export type ThemePreference = 'system' | 'light' | 'dark'

const KEY = 'pr-reviewer-theme'
const systemDark = window.matchMedia('(prefers-color-scheme: dark)')
const listeners = new Set<() => void>()

function read(): ThemePreference {
  try {
    const saved = localStorage.getItem(KEY)
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved
  } catch {
    // storage unavailable: the system's
  }
  return 'system'
}

let preference = read()

function apply() {
  const dark = preference === 'dark' || (preference === 'system' && systemDark.matches)
  document.documentElement.classList.toggle('dark', dark)
  if (inTauri) void getCurrentWindow().setTheme(preference === 'system' ? null : preference).catch(() => {})
}

export function initTheme() {
  apply()
  systemDark.addEventListener('change', apply)
}

export function setTheme(next: ThemePreference) {
  preference = next
  try {
    localStorage.setItem(KEY, next)
  } catch {
    // applies for this session
  }
  apply()
  listeners.forEach((l) => l())
}

export function useTheme(): ThemePreference {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    () => preference,
  )
}
