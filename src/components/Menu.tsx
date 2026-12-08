import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { cn } from '@/lib/utils'

/**
 * A menu under the button that opens it (`trigger`): its first item takes the focus, the arrows move between items,
 * Escape closes it and gives the focus back to the button, a click elsewhere closes it. Items are elements with a
 * `menuitem…` role.
 */
export function Menu({
  open,
  setOpen,
  trigger,
  label,
  className,
  children,
}: {
  open: boolean
  setOpen: (open: boolean) => void
  trigger: RefObject<HTMLElement | null>
  label: string
  className?: string
  children: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const items = () => [...(box.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [])]
    ;(items().find((i) => i.getAttribute('aria-checked') === 'true') ?? items()[0])?.focus()
    const close = (focus: boolean) => {
      setOpen(false)
      if (focus) trigger.current?.focus()
    }
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (!box.current?.contains(target) && !trigger.current?.contains(target)) close(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close(true)
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const list = items()
        const at = list.indexOf(document.activeElement as HTMLElement)
        list[(at + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length]?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, setOpen, trigger])

  if (!open) return null
  return (
    <div ref={box} role="menu" aria-label={label} className={cn('pop absolute z-20 mt-1 rounded-[12px] bg-popover p-1 shadow-float', className)}>
      {children}
    </div>
  )
}
