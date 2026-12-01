import { getCurrentWindow } from '@tauri-apps/api/window'
import { Copy, Minus, PanelLeft, PanelLeftClose, Square, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Mark } from '@/components/Spinner'
import { inTauri } from '@/lib/api'
import { useLayout } from '@/lib/layout'
import { cn } from '@/lib/utils'

function ControlButton({ label, onClick, danger, children }: { label: string; onClick: () => void; danger?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={cn(
        'flex h-full w-11.5 items-center justify-center text-muted-foreground transition-colors hover:text-foreground',
        danger ? 'hover:bg-close hover:text-close-fg' : 'hover:bg-accent',
      )}
    >
      {children}
    </button>
  )
}

/**
 * The window has no native title bar (see `decorations` in tauri.conf.json): this is it. It drags the window and
 * maximises it on a double click; it shows or hides the sidebar, and its right end has the usual three buttons (in the
 * app: a browser has its own).
 */
export function TitleBar() {
  const [title, setTitle] = useState('Difflet')
  const [maximized, setMaximized] = useState(false)
  const side = useLayout((s) => s.side)
  const toggleSide = useLayout((s) => s.toggleSide)

  useEffect(() => {
    if (!inTauri) return
    const win = getCurrentWindow()
    // "Difflet Dev" in the development build, as its own config says
    win.title().then(setTitle).catch(() => {})
    const sync = () => win.isMaximized().then(setMaximized).catch(() => {})
    void sync()
    const unlisten = win.onResized(sync)
    return () => void unlisten.then((off) => off())
  }, [])

  const win = inTauri ? getCurrentWindow() : null
  const sideLabel = side ? 'Hide sidebar' : 'Show sidebar'

  return (
    <div data-tauri-drag-region className="relative flex h-9 shrink-0 select-none items-center border-b bg-bar text-foreground">
      <div data-tauri-drag-region className="flex items-center gap-2 pl-3.5">
        <span data-tauri-drag-region className="pointer-events-none flex items-center">
          <Mark />
        </span>
        <span data-tauri-drag-region className="pointer-events-none text-xs font-medium text-muted-foreground">
          {title}
        </span>
      </div>
      <button
        type="button"
        aria-pressed={side}
        aria-label={sideLabel}
        title={`${sideLabel} (Ctrl B)`}
        onClick={toggleSide}
        className="ml-2 flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        {side ? <PanelLeftClose className="size-4" /> : <PanelLeft className="size-4" />}
      </button>
      {win && (
        <div className="relative ml-auto flex h-full">
          <ControlButton label="Minimize" onClick={() => void win.minimize()}>
            <Minus className="size-4" />
          </ControlButton>
          <ControlButton label={maximized ? 'Restore' : 'Maximize'} onClick={() => void win.toggleMaximize()}>
            {maximized ? <Copy className="size-3 -scale-x-100" /> : <Square className="size-3" />}
          </ControlButton>
          <ControlButton label="Close" danger onClick={() => void win.close()}>
            <X className="size-4" />
          </ControlButton>
        </div>
      )}
    </div>
  )
}
