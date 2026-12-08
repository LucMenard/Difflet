// Colours a diff's lines with Shiki, loaded on first use with only the grammar a file needs. The JavaScript regex
// engine needs no WebAssembly, which the window's content policy doesn't allow.
//
// A diff shows two files at once: the base's lines (context and removed) and the pull request's (context and added).
// Each side is coloured as its own text, line after line, so a string or a comment that spans lines stays one; the
// state starts again at each hunk, as the lines between hunks aren't there.
import type { DiffRow } from './diff.ts'
import { markTemplateActions, type Grammar, type LanguageId, type Token } from './syntax.ts'

/** The colours, as the CSS variables index.css defines for each theme */
const C = {
  property: 'var(--sx-k)',
  string: 'var(--sx-s)',
  number: 'var(--sx-n)',
  keyword: 'var(--sx-w)',
  func: 'var(--sx-f)',
  comment: 'var(--sx-c)',
  punctuation: 'var(--sx-p)',
  heading: 'var(--sx-h)',
}

/** TextMate scopes to the eight colours: keywords, property names, strings, numbers, comments, punctuation… */
const THEME = {
  name: 'leafdiff',
  type: 'dark' as const,
  fg: 'var(--fg)',
  bg: 'transparent',
  settings: [
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: C.comment, fontStyle: 'italic' } },
    { scope: ['string', 'string.quoted', 'string.unquoted', 'markup.inline.raw', 'markup.fenced_code', 'string.other.link'], settings: { foreground: C.string } },
    { scope: ['constant.numeric', 'constant.language', 'constant.character.escape', 'constant.other'], settings: { foreground: C.number } },
    {
      scope: ['keyword', 'storage', 'storage.type', 'storage.modifier', 'keyword.control', 'support.type', 'entity.name.type', 'support.class', 'variable.language'],
      settings: { foreground: C.keyword },
    },
    {
      scope: [
        'entity.name.tag',
        'support.type.property-name',
        'meta.mapping.key',
        'variable.other.property',
        'variable.other.object.property',
        'entity.other.attribute-name',
        'variable.other.readwrite.hcl',
        'variable.parameter',
        'variable.other',
      ],
      settings: { foreground: C.property },
    },
    { scope: ['entity.name.function', 'support.function', 'meta.function-call entity.name.function'], settings: { foreground: C.func } },
    { scope: ['punctuation', 'keyword.operator', 'meta.brace', 'punctuation.separator', 'punctuation.definition.string'], settings: { foreground: C.punctuation } },
    { scope: ['markup.heading', 'entity.name.section', 'punctuation.definition.heading'], settings: { foreground: C.heading, fontStyle: 'bold' } },
    { scope: ['markup.bold'], settings: { fontStyle: 'bold' } },
    { scope: ['markup.italic'], settings: { fontStyle: 'italic' } },
    { scope: ['markup.underline.link'], settings: { foreground: C.heading } },
  ],
}

type Highlighter = Awaited<ReturnType<typeof import('shiki/core')['createHighlighterCore']>>

const GRAMMARS: Record<Grammar, () => Promise<unknown>> = {
  yaml: () => import('@shikijs/langs/yaml'),
  hcl: () => import('@shikijs/langs/hcl'),
  json: () => import('@shikijs/langs/json'),
  csharp: () => import('@shikijs/langs/csharp'),
  python: () => import('@shikijs/langs/python'),
  shellscript: () => import('@shikijs/langs/shellscript'),
  powershell: () => import('@shikijs/langs/powershell'),
  markdown: () => import('@shikijs/langs/markdown'),
}

let highlighter: Promise<Highlighter> | null = null
const loading = new Map<Grammar, Promise<void>>()

async function ready(grammar: Grammar): Promise<Highlighter> {
  highlighter ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] = await Promise.all([import('shiki/core'), import('shiki/engine/javascript')])
    return createHighlighterCore({ themes: [THEME], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }) })
  })()
  const hl = await highlighter
  let load = loading.get(grammar)
  if (!load) {
    load = GRAMMARS[grammar]().then((mod) => hl.loadLanguage((mod as { default: Parameters<Highlighter['loadLanguage']>[0] }).default))
    loading.set(grammar, load)
  }
  await load
  return hl
}

/** Past this many rows a file stays plain: colouring it would hold the window up */
export const MAX_COLOURED_ROWS = 5000
/** A longer line is left plain: grammars can take long on minified code */
const MAX_LINE = 1000

/** Each row's tokens, by its index in `rows`; rows that aren't code (hunk headers, notes) have none */
export async function colourRows(rows: DiffRow[], language: { id: LanguageId; grammar: Grammar }): Promise<(Token[] | null)[]> {
  const out: (Token[] | null)[] = rows.map(() => null)
  if (rows.length > MAX_COLOURED_ROWS) return out
  const hl = await ready(language.grammar)
  type State = ReturnType<Highlighter['codeToTokens']>['grammarState']
  let base: State
  let head: State
  const line = (text: string, state: State) => {
    if (text.length > MAX_LINE) return { tokens: [{ content: text }], state: undefined }
    const result = hl.codeToTokens(text, { lang: language.grammar, theme: 'leafdiff', grammarState: state })
    return { tokens: (result.tokens[0] ?? []) as Token[], state: result.grammarState }
  }
  rows.forEach((row, i) => {
    if (row.kind === 'hunk') {
      base = undefined
      head = undefined
      return
    }
    if (row.kind === 'note') return
    let tokens: Token[]
    if (row.kind === 'del') {
      ;({ tokens, state: base } = line(row.text, base))
    } else {
      ;({ tokens, state: head } = line(row.text, head))
      // A context line is on both sides: the base's state goes through it too
      if (row.kind === 'ctx') base = line(row.text, base).state
    }
    out[i] = language.id === 'gotmpl' ? markTemplateActions(tokens, C.keyword) : tokens
  })
  return out
}
