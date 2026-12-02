// Making something draggable: a pull request's row, a finding's grip, a file's row.
import type { DragEvent } from 'react'
import { dragKey, type Dragged } from '@/lib/drag'
import { useApp } from '@/lib/store'

let starting: number | undefined

/**
 * The props of a drag handle. `make` says what is dragged, as the drag starts; `text` is what another app would get;
 * `image` picks what follows the pointer when the handle is only a part of it (a finding's grip).
 */
export function dragSource(make: () => Dragged, text: string, image?: (handle: HTMLElement) => Element | null) {
  return {
    draggable: true,
    onDragStart: (e: DragEvent<HTMLElement>) => {
      const dragged = make()
      e.dataTransfer.effectAllowed = 'move'
      try {
        e.dataTransfer.setData('text/plain', text)
      } catch {
        // some webviews refuse; the drag still works through our own state
      }
      const shown = image?.(e.currentTarget)
      if (shown) e.dataTransfer.setDragImage(shown, 16, 16)
      // Changing the page inside dragstart can cancel the drag in Chromium: say it right after
      window.clearTimeout(starting)
      starting = window.setTimeout(() => useApp.getState().startDrag(dragged), 0)
    },
    onDragEnd: () => {
      // A drag that ended before it was said never starts
      window.clearTimeout(starting)
      useApp.getState().endDrag()
    },
  }
}

/** Whether this is what is being dragged: it is dimmed where it was picked up */
export function useDragging(key: string): boolean {
  return useApp((s) => (s.drag ? dragKey(s.drag) === key : false))
}
