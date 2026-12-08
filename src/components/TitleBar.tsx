import { getCurrentWindow } from '@tauri-apps/api/window'
import { Copy, Minus, Search, SlidersHorizontal, Square, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Logo } from '@/components/Logo'
import { Requests } from '@/features/requests/Requests'
import { inTauri } from '@/lib/api'
import { useConnectors, useSprocketReady } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'

function ControlButton({ label, onClick, danger, children }: { label: string; onClick: () => void; danger?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={cn(
        'flex size-9 items-center justify-center rounded-[10px] text-muted-foreground transition-colors hover:text-foreground',
        danger ? 'hover:bg-close hover:text-close-fg' : 'hover:bg-accent',
      )}
    >
      {children}
    </button>
  )
}

/** Two letters for whoever is signed in: the first connector's login */
function initials(login: string | undefined): string {
  const letters = (login ?? '').replace(/[^\p{L}\p{N}]/gu, '')
  return letters.slice(0, 2).toUpperCase() || '?'
}

/**
 * The window has no native title bar (see `decorations` in tauri.conf.json): this floating bar is it, as on the V3
 * canvas. It drags the window and maximises it on a double click; it holds the screens (one today: Reviews), the
 * search that opens the command palette, Settings, who is signed in, and the window's three buttons.
 */
export function TitleBar() {
  const [title, setTitle] = useState('LeafDiff')
  const [maximized, setMaximized] = useState(false)
  const setPalette = useApp((s) => s.setPalette)
  const openSettings = useApp((s) => s.openSettings)
  const unpick = useApp((s) => s.unpick)
  const connectors = useConnectors().data ?? []
  const sprocket = useSprocketReady()

  useEffect(() => {
    if (!inTauri) return
    const win = getCurrentWindow()
    // "LeafDiff Dev" in the development build, as its own config says
    win.title().then(setTitle).catch(() => {})
    const sync = () => win.isMaximized().then(setMaximized).catch(() => {})
    void sync()
    const unlisten = win.onResized(sync)
    return () => void unlisten.then((off) => off())
  }, [])

  const win = inTauri ? getCurrentWindow() : null
  const first = connectors[0]
  // Who is signed in where, and whether Sprocket answers: what the list's footer used to say
  const who = [
    connectors.length === 0 ? 'No connector' : connectors.length === 1 ? `${first.login} on ${first.name}` : connectors.map((c) => `${c.login} on ${c.name}`).join(', '),
    sprocket ? 'Sprocket connected' : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <header
      data-tauri-drag-region
      className="flex h-14 shrink-0 select-none items-center gap-[1.125rem] rounded-[20px] bg-card py-2 pr-2.5 pl-[1.125rem] text-foreground"
    >
      <span data-tauri-drag-region className="flex items-center gap-2.5 text-[0.9375rem] font-semibold">
        <Logo />
        <span data-tauri-drag-region className="pointer-events-none">
          {title}
        </span>
      </span>
      <nav aria-label="LeafDiff" className="flex gap-0.5">
        {/* One screen today. A click goes back to the board, as closing the open pull request does */}
        <button type="button" aria-current="page" onClick={unpick} className="flex h-[2.375rem] items-center rounded-[12px] bg-muted px-3.5 text-[0.8125rem] font-semibold">
          Reviews
        </button>
      </nav>
      <span data-tauri-drag-region className="h-full flex-1" />
      <button
        type="button"
        onClick={() => setPalette(true)}
        className="flex h-10 w-[18.75rem] min-w-0 shrink items-center gap-2.5 rounded-[12px] bg-muted px-3 text-left text-[0.8125rem] text-muted-foreground transition-colors hover:bg-accent"
      >
        <Search className="size-[0.9375rem] shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">Search pull requests, or run a command…</span>
        <kbd className="text-xs">Ctrl K</kbd>
      </button>
      <span className="flex items-center gap-1.5">
        <Requests />
        <button
          type="button"
          aria-label="Settings"
          title="Settings (Ctrl ,)"
          onClick={() => openSettings()}
          className="flex size-10 items-center justify-center rounded-[12px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <SlidersHorizontal className="size-[1.125rem]" />
        </button>
        <button
          type="button"
          aria-label={`Signed in: ${who}. Open the accounts`}
          title={who}
          onClick={() => openSettings('accounts')}
          className="relative flex size-[2.125rem] items-center justify-center rounded-full bg-muted text-xs font-semibold"
        >
          {initials(first?.login)}
          {sprocket && <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-card bg-[var(--t-d)]" aria-hidden />}
        </button>
      </span>
      {win && (
        <span className="flex items-center gap-0.5 border-l border-[var(--line)] pl-2">
          <ControlButton label="Minimize" onClick={() => void win.minimize()}>
            <Minus className="size-4" />
          </ControlButton>
          <ControlButton label={maximized ? 'Restore' : 'Maximize'} onClick={() => void win.toggleMaximize()}>
            {maximized ? <Copy className="size-3 -scale-x-100" /> : <Square className="size-3" />}
          </ControlButton>
          <ControlButton label="Close" danger onClick={() => void win.close()}>
            <X className="size-4" />
          </ControlButton>
        </span>
      )}
    </header>
  )
}
