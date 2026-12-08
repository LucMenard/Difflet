import { useEffect, useState } from 'react'
import { useCodeColours } from '@/lib/codeColours'
import type { DiffRow } from '@/lib/diff'
import { colourRows } from '@/lib/highlight'
import { languageOf, type Token } from '@/lib/syntax'

/** The file's language as you set it up, or null when it stays plain */
export function useLanguage(path: string) {
  const { on, extensions } = useCodeColours()
  return on ? languageOf(path, extensions) : null
}

/** Each row's tokens once the file is coloured; null meanwhile, and for plain files (the rows show as text) */
export function useColouredRows(path: string, rows: DiffRow[]): (Token[] | null)[] | null {
  const language = useLanguage(path)
  const [coloured, setColoured] = useState<{ rows: DiffRow[]; tokens: (Token[] | null)[] } | null>(null)
  useEffect(() => {
    if (!language) return
    let live = true
    colourRows(rows, language).then(
      (tokens) => live && setColoured({ rows, tokens }),
      // Colours are a nicety: a grammar that fails leaves the file plain
      (e) => console.warn(`Could not colour ${path}:`, e),
    )
    return () => {
      live = false
    }
  }, [path, rows, language])
  // Tokens of other rows (the diff changed meanwhile) aren't shown
  return language && coloured?.rows === rows ? coloured.tokens : null
}
