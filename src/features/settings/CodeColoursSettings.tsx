import { X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { setCodeColours, useCodeColours } from '@/lib/codeColours'
import { LANGUAGES, languageById, normalizeExtension } from '@/lib/syntax'
import { Choice, Row } from './rows'

const onOff: ['on' | 'off', string][] = [
  ['on', 'On'],
  ['off', 'Off'],
]

/** Settings › Code colours: on or off, Standard or Soft, Markdown rendered, and your own extensions */
export function CodeColoursSettings() {
  const colours = useCodeColours()
  const [ext, setExt] = useState('')
  const [lang, setLang] = useState<string>(LANGUAGES[0].id)
  const name = normalizeExtension(ext)
  const add = () => {
    if (!name) return
    setCodeColours({ extensions: { ...colours.extensions, [name]: lang } })
    setExt('')
  }
  const remove = (key: string) => {
    const { [key]: _, ...rest } = colours.extensions
    setCodeColours({ extensions: rest })
  }
  const mine = Object.entries(colours.extensions).sort(([a], [b]) => a.localeCompare(b))
  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-[0.8125rem] leading-[1.55] text-muted-foreground">
        Code in the diff is coloured by language, like in your editor. The language is chosen from the file extension.
      </p>
      <Row label="Colour the code" hint="Off: added lines are green and removed lines red, nothing else">
        <Choice label="Colour the code" value={colours.on ? 'on' : 'off'} options={onOff} onChange={(v) => setCodeColours({ on: v === 'on' })} />
      </Row>
      <Row label="Colours" hint="Standard follows the app theme, dark or light; Soft is quieter">
        <Choice
          label="Colours"
          value={colours.soft ? 'soft' : 'standard'}
          options={[
            ['standard', 'Standard'],
            ['soft', 'Soft'],
          ]}
          onChange={(v) => setCodeColours({ soft: v === 'soft' })}
        />
      </Row>
      <Row label="Render Markdown files" hint="Open .md files formatted; each file can switch back to Source">
        <Choice
          label="Render Markdown files"
          value={colours.renderMarkdown ? 'on' : 'off'}
          options={onOff}
          onChange={(v) => setCodeColours({ renderMarkdown: v === 'on' })}
        />
      </Row>

      <h4 className="mt-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">Languages</h4>
      <ul className="flex flex-col gap-1 rounded-[12px] bg-muted px-3 py-2 text-[0.8125rem]">
        {LANGUAGES.map((l) => (
          <li key={l.id} className="flex items-center gap-3">
            <span className="min-w-0 flex-1 font-semibold">{l.name}</span>
            <span className="font-mono text-xs text-muted-foreground">{l.extensions.map((e) => `.${e}`).join('  ')}</span>
          </li>
        ))}
        <li className="flex items-center gap-3 text-muted-foreground">
          <span className="min-w-0 flex-1">Anything else</span>
          <span className="text-xs">No colouring</span>
        </li>
      </ul>

      <h4 className="mt-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">Your extensions</h4>
      {mine.length > 0 && (
        <ul className="flex flex-col gap-1">
          {mine.map(([key, id]) => (
            <li key={key} className="flex items-center gap-3 rounded-[12px] bg-muted py-1 pr-1 pl-3 text-[0.8125rem]">
              <span className="font-mono">.{key}</span>
              <span className="min-w-0 flex-1 text-muted-foreground">coloured as {languageById(id)?.name}</span>
              <Button variant="ghost" size="icon-xs" aria-label={`Stop colouring .${key} as ${languageById(id)?.name}`} onClick={() => remove(key)}>
                <X />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
      >
        <Input aria-label="Extension" placeholder="Extension, like j2" value={ext} onChange={(e) => setExt(e.target.value)} className="h-8 w-44" />
        <select
          aria-label="Language"
          value={lang}
          onChange={(e) => setLang(e.target.value)}
          className="h-8 rounded-[10px] border border-transparent bg-background px-2 text-sm"
        >
          {LANGUAGES.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <Button type="submit" size="sm" variant="outline" disabled={!name}>
          Add an extension
        </Button>
        {ext.trim() !== '' && !name && <span className="text-xs text-[var(--sev-high)]">Letters, digits, - and _ only</span>}
      </form>
      <p className="text-xs text-muted-foreground">Yours come first: map .tf to another language, or a new extension to one of these.</p>
    </div>
  )
}
