// Text size and code size: kept in this window's storage, like the theme (a convenience; nothing breaks without it).
// Text size scales the root font size, which every rem-based size follows; code size sets the diff's lines alone.
import { useSyncExternalStore } from 'react'

export type TextSize = 'small' | 'default' | 'large' | 'larger'
export type CodeSize = 12 | 13 | 14 | 16

export const TEXT_SIZES: [TextSize, string][] = [
  ['small', 'Small'],
  ['default', 'Default'],
  ['large', 'Large'],
  ['larger', 'Larger'],
]
export const CODE_SIZES: CodeSize[] = [12, 13, 14, 16]

const SCALE: Record<TextSize, number> = { small: 0.93, default: 1, large: 1.13, larger: 1.26 }
/** Each code size's line height: tall enough for the comment buttons on the lines */
const CODE_LINE: Record<CodeSize, number> = { 12: 22, 13: 24, 14: 26, 16: 28 }

const TEXT_KEY = 'leafdiff-text-size'
const CODE_KEY = 'leafdiff-code-size'
const listeners = new Set<() => void>()

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // applies for this session
  }
}

export function parseTextSize(raw: string | null): TextSize {
  return raw !== null && Object.hasOwn(SCALE, raw) ? (raw as TextSize) : 'default'
}

export function parseCodeSize(raw: string | null): CodeSize {
  const n = Number(raw)
  return (CODE_SIZES as number[]).includes(n) ? (n as CodeSize) : 12
}

/** The next size up or down, staying at the ends */
export function stepTextSize(from: TextSize, by: 1 | -1): TextSize {
  const order = TEXT_SIZES.map(([id]) => id)
  const i = order.indexOf(from) + by
  return order[Math.max(0, Math.min(order.length - 1, i))]
}

let text = parseTextSize(stored(TEXT_KEY))
let code = parseCodeSize(stored(CODE_KEY))

function apply() {
  const style = document.documentElement.style
  style.fontSize = `${SCALE[text] * 100}%`
  style.setProperty('--code-size', `${code}px`)
  style.setProperty('--code-line', `${CODE_LINE[code]}px`)
}

function changed() {
  apply()
  listeners.forEach((l) => l())
}

export function initTextSize() {
  apply()
}

export function setTextSize(next: TextSize) {
  text = next
  store(TEXT_KEY, next)
  changed()
}

export function setCodeSize(next: CodeSize) {
  code = next
  store(CODE_KEY, String(next))
  changed()
}

/** Ctrl + and Ctrl −, from anywhere */
export function stepText(by: 1 | -1) {
  setTextSize(stepTextSize(text, by))
}

function subscribe(l: () => void) {
  listeners.add(l)
  return () => void listeners.delete(l)
}

export function useTextSize(): TextSize {
  return useSyncExternalStore(subscribe, () => text)
}

export function useCodeSize(): CodeSize {
  return useSyncExternalStore(subscribe, () => code)
}
