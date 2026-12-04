import { cn } from '@/lib/utils'

/**
 * LeafDiff's mark from the V3 canvas: a leaf split in two halves, a minus on one and a plus on the other. The leaf sways,
 * faster while agents are at work on a pull request (`busy`).
 */
export function Logo({ busy, className }: { busy?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden className={cn('size-7 shrink-0', className)}>
      <rect x="0.5" y="0.5" width="63" height="63" rx="15" fill="#16594A" />
      <g className={cn('df-leaf', busy && 'busy')}>
        <path d="M16 48 C16 28 28 16 49 15 Z" fill="#FF9B7F" />
        <path d="M16 48 L49 15 C48 36 36 48 16 48 Z" fill="#7FE3AB" />
        <path d="M11.5 52.5 L44 20" stroke="#16594A" strokeWidth="2.6" strokeLinecap="round" />
        <path d="M21.5 26.5 H29.5" stroke="#16594A" strokeWidth="3" strokeLinecap="round" />
        <path d="M34.5 38.5 H42.5 M38.5 34.5 V42.5" stroke="#16594A" strokeWidth="3" strokeLinecap="round" />
      </g>
    </svg>
  )
}
