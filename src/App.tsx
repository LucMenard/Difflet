import { useEffect } from 'react'
import { Resizer } from '@/components/Resizer'
import { TitleBar } from '@/components/TitleBar'
import { DropOverlay } from '@/features/drag/DropOverlay'
import { Notice, ReviewersPanel } from '@/features/drag/ReviewersPanel'
import { ExplainPanel } from '@/features/explain/ExplainPanel'
import { PrList } from '@/features/list/PrList'
import { CommandPalette } from '@/features/palette/CommandPalette'
import { PrPane } from '@/features/pr/PrPane'
import { SettingsDialog } from '@/features/settings/SettingsDialog'
import { UpdateNotice } from '@/features/update/UpdateNotice'
import { itemKey } from '@/lib/items'
import { useLayout } from '@/lib/layout'
import { useRunsRefresh, useSprocketReady } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { setTextSize, stepText } from '@/lib/textSize'
import { cn } from '@/lib/utils'

export default function App() {
  const picked = useApp((s) => s.picked)
  const explaining = useApp((s) => s.explaining)
  const settingsOpen = useApp((s) => s.settingsOpen)
  const paletteOpen = useApp((s) => s.paletteOpen)
  const side = useLayout((s) => s.side)
  const sideW = useLayout((s) => s.sideW)
  // Explanations come from Sprocket: without it the panel isn't there
  const sprocketReady = useSprocketReady()
  useRunsRefresh()

  // Ctrl B shows or hides the list, Ctrl K opens the palette, Ctrl , opens Settings; Ctrl + and Ctrl − change the
  // text size, Ctrl 0 puts it back
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        // With or without Shift: + is Shift = on many keyboards, and the keypad has its own
        const by = e.key === '+' || e.key === '=' ? 1 : e.key === '-' ? -1 : 0
        if (by) {
          e.preventDefault()
          stepText(by)
          return
        }
        // By the key's place: the top row's 0 needs Shift on AZERTY
        if (e.code === 'Digit0' || e.code === 'Numpad0') {
          e.preventDefault()
          setTextSize('default')
          return
        }
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return
      const key = e.key.toLowerCase()
      if (key === 'b') {
        e.preventDefault()
        useLayout.getState().toggleSide()
      } else if (key === 'k') {
        e.preventDefault()
        const app = useApp.getState()
        app.setPalette(!app.paletteOpen)
      } else if (key === ',') {
        e.preventDefault()
        useApp.getState().openSettings()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    // V3: floating panels on the ground. With no pull request open, the list takes the width and shows the board
    <div className="flex h-screen flex-col gap-3.5 bg-background p-3.5 text-foreground">
      <TitleBar />
      <UpdateNotice />
      <div className="relative flex min-h-0 flex-1">
        {(side || !picked) && (
          <section
            aria-label="Reviews"
            style={picked ? { width: sideW } : undefined}
            className={cn('pane relative flex min-w-0 flex-col overflow-hidden rounded-[22px] bg-card', picked ? 'max-w-full shrink-0' : 'flex-1')}
          >
            <PrList wide={!picked} />
            {/* With no pull request open, what is dragged drops over the board */}
            {!picked && <DropOverlay />}
          </section>
        )}
        {picked && side && <Resizer panel="sideW" dir={1} label="Resize the list" gap />}
        {picked && (
          <main className="enter relative min-w-0 flex-1 overflow-hidden rounded-[22px] bg-card">
            <PrPane key={`${picked.connector}/${picked.repo}#${picked.number}`} id={picked} />
            {/* Over the pull request: the list stays in view */}
            <DropOverlay />
          </main>
        )}
        {picked && explaining && sprocketReady && (
          <>
            <Resizer panel="exW" dir={-1} label="Resize explanation panel" gap />
            {/* A new item starts the panel afresh */}
            <ExplainPanel key={`${picked.connector}/${picked.repo}#${picked.number} ${itemKey(explaining)}`} id={picked} item={explaining} />
          </>
        )}
        <ReviewersPanel />
        <Notice />
      </div>
      {paletteOpen && <CommandPalette />}
      {settingsOpen && <SettingsDialog />}
    </div>
  )
}
