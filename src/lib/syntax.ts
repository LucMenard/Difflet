// Which language a file's code is coloured as, from its extension, and the colour of each kind of token. No imports
// with `@/`: the tests run with Node alone.

/** The languages LeafDiff colours: `grammar` is Shiki's name for it */
export const LANGUAGES = [
  { id: 'yaml', name: 'YAML', grammar: 'yaml', extensions: ['yaml', 'yml'] },
  { id: 'hcl', name: 'HCL (OpenTofu, Terraform)', grammar: 'hcl', extensions: ['tofu', 'tf', 'tfvars', 'hcl'] },
  { id: 'json', name: 'JSON', grammar: 'json', extensions: ['json'] },
  { id: 'csharp', name: 'C#', grammar: 'csharp', extensions: ['cs'] },
  { id: 'python', name: 'Python', grammar: 'python', extensions: ['py'] },
  { id: 'bash', name: 'Bash', grammar: 'shellscript', extensions: ['sh', 'bash'] },
  { id: 'powershell', name: 'PowerShell', grammar: 'powershell', extensions: ['ps1', 'psm1', 'psd1'] },
  { id: 'markdown', name: 'Markdown', grammar: 'markdown', extensions: ['md', 'markdown'] },
  // There is no Go template grammar: YAML, with the template's {{ actions }} picked out on top (Helm's charts)
  { id: 'gotmpl', name: 'Go templates (Helm)', grammar: 'yaml', extensions: ['tpl', 'gotmpl'] },
] as const

export type LanguageId = (typeof LANGUAGES)[number]['id']
export type Grammar = (typeof LANGUAGES)[number]['grammar']

/** An extension is letters, digits, `_` and `-`, without its dot */
export function normalizeExtension(raw: string): string | null {
  const ext = raw.trim().replace(/^\*?\./, '').toLowerCase()
  return /^[a-z0-9_-]{1,20}$/.test(ext) ? ext : null
}

export function languageById(id: string) {
  return LANGUAGES.find((l) => l.id === id) ?? null
}

/** The file's language: the extensions you mapped first, then the built-in ones; null for plain text */
export function languageOf(path: string, extra: Record<string, string> = {}) {
  const name = path.split('/').pop() ?? path
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  const ext = name.slice(dot + 1).toLowerCase()
  const mapped = Object.hasOwn(extra, ext) ? languageById(extra[ext]) : null
  return mapped ?? LANGUAGES.find((l) => (l.extensions as readonly string[]).includes(ext)) ?? null
}

/** A run of a line's text and its colour (a CSS value), as the highlighter gives it */
export interface Token {
  content: string
  color?: string
  fontStyle?: number
}

/** Picks out the `{{ … }}` actions of a Go template in a line's tokens, in the template colour */
export function markTemplateActions(tokens: Token[], color: string): Token[] {
  const text = tokens.map((t) => t.content).join('')
  const ranges: [number, number][] = []
  const action = /\{\{.*?\}\}/g
  for (let m = action.exec(text); m; m = action.exec(text)) ranges.push([m.index, m.index + m[0].length])
  if (ranges.length === 0) return tokens
  const out: Token[] = []
  let at = 0
  for (const t of tokens) {
    const end = at + t.content.length
    let from = at
    // Cut the token where an action starts or ends
    const cuts = ranges.flatMap(([a, b]) => [a, b]).filter((c) => c > at && c < end)
    for (const cut of [...cuts, end]) {
      const content = text.slice(from, cut)
      const inAction = ranges.some(([a, b]) => from >= a && cut <= b)
      out.push(inAction ? { content, color } : { ...t, content })
      from = cut
    }
    at = end
  }
  return out
}
