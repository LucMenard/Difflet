import { useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { LIMITS, useLayout } from '@/lib/layout'
import { cn } from '@/lib/utils'

/**
 * The handle between two panels: drag it, or focus it and use the arrow keys, to resize the panel it belongs to.
 * `dir` is 1 when dragging right widens the panel (it sits left of the handle), -1 when it narrows it. `quiet`: no
 * line until pointed at (between two boxes that have their own borders).
 */
export function Resizer({ panel, dir, label, quiet, gap }: { panel: keyof typeof LIMITS; dir: 1 | -1; label: string; quiet?: boolean; gap?: boolean }) {
  const width = useLayout((s) => s[panel])
  const setWidth = useLayout((s) => s.setWidth)
  const drag = useRef<{ x: number; w: number } | null>(null)
  const [min, max] = LIMITS[panel]

  const down = (e: PointerEvent<HTMLButtonElement>) => {
    e.preventDefault()
    // The pointer is captured by the handle alone, for the time of the drag: clicks elsewhere are untouched
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, w: width }
  }
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    if (drag.current) setWidth(panel, drag.current.w + dir * (e.clientX - drag.current.x), false)
  }
  const up = (e: PointerEvent<HTMLButtonElement>) => {
    if (drag.current) setWidth(panel, useLayout.getState()[panel])
    drag.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
  }
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    setWidth(panel, width + (e.key === 'ArrowRight' ? 16 : -16) * dir)
  }

  if (gap) {
    // Between two floating panels (V3): the gap itself is the handle, a short bar in its middle
    return (
      <button
        type="button"
        role="separator"
        aria-orientation="vertical"
        aria-label={`${label} (arrow keys)`}
        aria-valuenow={width}
        aria-valuemin={min}
        aria-valuemax={max}
        title="Drag to resize"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onKeyDown={key}
        className="group/rz flex w-3.5 shrink-0 cursor-col-resize touch-none items-center justify-center self-stretch outline-none"
      >
        <span className="h-11 w-1 rounded-full bg-seg transition-colors group-hover/rz:bg-m2 group-focus-visible/rz:bg-m2 group-active/rz:bg-m2" />
      </button>
    )
  }

  return (
    <button
      type="button"
      role="separator"
      aria-orientation="vertical"
      aria-label={`${label} (arrow keys)`}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      title="Drag to resize"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onKeyDown={key}
      className="group/rz relative z-10 -mx-1 flex w-2 shrink-0 cursor-col-resize justify-center self-stretch outline-none"
    >
      <span
        className={cn(
          'h-full w-px transition-colors group-hover/rz:w-0.5 group-hover/rz:bg-[var(--run)] group-focus-visible/rz:w-0.5 group-focus-visible/rz:bg-[var(--run)]',
          !quiet && 'bg-border',
        )}
      />
    </button>
  )
}
