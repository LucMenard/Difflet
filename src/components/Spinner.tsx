import { cn } from '@/lib/utils'

const STROKES = ['M300 270 L512 520', 'M724 270 L512 520', 'M512 520 L512 770']

/** The logo's three strokes (see `.spinner` in index.css): the light passes from one to the next. */
export function Spinner({ className, label = 'Loading' }: { className?: string; label?: string }) {
  return (
    <svg role="img" aria-label={label} viewBox="250 220 524 600" className={cn('spinner size-4', className)}>
      {STROKES.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  )
}

/** The same strokes, still. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="250 220 524 600" className={cn('spinner-mark size-3.5', className)}>
      {STROKES.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  )
}
