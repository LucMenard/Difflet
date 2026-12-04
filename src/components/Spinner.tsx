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

const GEAR =
  'M27.35 13.58 L27.78 8.37 L36.22 8.37 L36.65 13.58 L41.74 15.68 L45.72 12.31 L51.69 18.28 L48.32 22.26 L50.42 27.35 L55.63 27.78 L55.63 36.22 L50.42 36.65 L48.32 41.74 L51.69 45.72 L45.72 51.69 L41.74 48.32 L36.65 50.42 L36.22 55.63 L27.78 55.63 L27.35 50.42 L22.26 48.32 L18.28 51.69 L12.31 45.72 L15.68 41.74 L13.58 36.65 L8.37 36.22 L8.37 27.78 L13.58 27.35 L15.68 22.26 L12.31 18.28 L18.28 12.31 L22.26 15.68 Z'

/** Sprocket's logo, as the V3 canvas draws it by what Sprocket does: an orange tile, a gear, three agents in a loop */
export function Mark({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 64 64" className={cn('size-3.5 shrink-0', className)}>
      <rect x="0.5" y="0.5" width="63" height="63" rx="15" fill="#E15F28" />
      <path d={GEAR} fill="none" stroke="#FFF6EE" strokeWidth="3.2" strokeLinejoin="round" />
      <path d="M32 24 L24.5 38.5 H39.5 L32 24" fill="none" stroke="#FFF6EE" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="32" cy="24" r="4.2" fill="#2B1A10" />
      <circle cx="24.5" cy="38.5" r="4.2" fill="#FFF6EE" />
      <circle cx="39.5" cy="38.5" r="4.2" fill="#FFF6EE" />
    </svg>
  )
}
