import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** A setting as the V3 card draws it: its name and what it does, the choice on the right */
export function Row({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="flex min-h-12 items-center gap-3 rounded-[12px] bg-muted px-3 py-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="text-[0.8125rem] font-semibold">{label}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </div>
      {children}
    </div>
  )
}

/** A choice of two or three, pressed one at a time */
export function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-0.5 rounded-[12px] bg-card p-[3px]">
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cn('h-8 rounded-[9px] px-3.5 text-[0.8125rem] font-semibold text-muted-foreground', value === v && 'bg-muted text-foreground shadow-[0_1px_3px_rgba(0,0,0,0.18)]')}
        >
          {text}
        </button>
      ))}
    </div>
  )
}
