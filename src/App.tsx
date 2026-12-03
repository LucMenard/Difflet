import { useEffect } from 'react'
import { Resizer } from '@/components/Resizer'
import { TitleBar } from '@/components/TitleBar'
import { DropOverlay } from '@/features/drag/DropOverlay'
import { ExplainPanel } from '@/features/explain/ExplainPanel'
import { PrList } from '@/features/list/PrList'
import { CommandPalette } from '@/features/palette/CommandPalette'
import { PrPane } from '@/features/pr/PrPane'
import { SettingsDialog } from '@/features/settings/SettingsDialog'
import { UpdateNotice } from '@/features/update/UpdateNotice'
import { itemKey } from '@/lib/items'
import { useLayout } from '@/lib/layout'
import { useSprocketReady } from '@/lib/queries'
import { useApp } from '@/lib/store'

function Empty({ side }: { side: boolean }) {
  return (
    <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
      {side ? 'Pick a pull request on the left.' : 'Show the sidebar (Ctrl B) or search (Ctrl K) to pick a pull request.'}
    </div>
  )
}

export default function App() {
  const picked = useApp((s) => s.picked)
  const explaining = useApp((s) => s.explaining)
  const settingsOpen = useApp((s) => s.settingsOpen)
  const paletteOpen = useApp((s) => s.paletteOpen)
  const side = useLayout((s) => s.side)
  const sideW = useLayout((s) => s.sideW)
  // Explanations come from Sprocket: without it the panel isn't there
  const sprocketReady = useSprocketReady()

  // Ctrl B shows or hides the sidebar, Ctrl K opens the palette
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return
      const key = e.key.toLowerCase()
      if (key === 'b') {
        e.preventDefault()
        useLayout.getState().toggleSide()
      } else if (key === 'k') {
        e.preventDefault()
        const app = useApp.getState()
        app.setPalette(!app.paletteOpen)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <TitleBar />
      <UpdateNotice />
      <div className="relative flex min-h-0 flex-1">
        {side && (
          <>
            <aside style={{ width: sideW }} className="flex max-w-full shrink-0 flex-col" aria-label="Pull requests">
              <PrList />
            </aside>
            <Resizer panel="sideW" dir={1} label="Resize sidebar" />
          </>
        )}
        <main className="min-w-0 flex-1 overflow-hidden">
          {picked ? <PrPane key={`${picked.connector}/${picked.repo}#${picked.number}`} id={picked} /> : <Empty side={side} />}
        </main>
        {picked && explaining && sprocketReady && (
          <>
            <Resizer panel="exW" dir={-1} label="Resize explanation panel" />
            {/* A new item starts the panel afresh */}
            <ExplainPanel key={`${picked.connector}/${picked.repo}#${picked.number} ${itemKey(explaining)}`} id={picked} item={explaining} />
          </>
        )}
        <DropOverlay />
      </div>
      {paletteOpen && <CommandPalette />}
      {settingsOpen && <SettingsDialog />}
    </div>
  )
}
