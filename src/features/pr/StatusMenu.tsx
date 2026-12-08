import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Menu } from '@/components/Menu'
import { api, messageOf, type PrDetail } from '@/lib/api'
import { autoStatus, isLocalStatus, LOCAL_STATUSES, STATUS_INFO, type LocalStatus } from '@/lib/localStatus'
import { keyOf } from '@/lib/drag'
import { useLocalFacts } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'

const pill = (tone: string) => ({ color: tone, background: `color-mix(in srgb, ${tone} 14%, transparent)` })

/** Your status of the pull request, beside where it stands on its host: worked out here, or set by hand from its menu */
export function StatusMenu({ pr }: { pr: PrDetail }) {
  const queryClient = useQueryClient()
  const asked = useMemo(() => [{ connector: pr.connector, repo: pr.repo, number: pr.number }], [pr.connector, pr.repo, pr.number])
  const facts = useLocalFacts(asked, pr.state === 'OPEN')
  // Asked from elsewhere (a drop, a command), before it showed or since: opens, once
  const key = keyOf(pr)
  const [open, setOpen] = useState(() => useApp.getState().statusMenu === key)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const take = (wanted: string | null) => {
      if (wanted !== key) return false
      useApp.getState().openStatusMenu(null)
      trigger.current?.focus()
      return true
    }
    take(useApp.getState().statusMenu)
    return useApp.subscribe((s) => {
      if (take(s.statusMenu)) setOpen(true)
    })
  }, [key])
  const set = useMutation({
    mutationFn: (status: LocalStatus | null) => api.setLocalStatus(pr, status),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['local-statuses'] }),
  })
  if (pr.state !== 'OPEN') return null

  const known = facts[`${pr.connector}/${pr.repo}#${pr.number}`]
  const auto = autoStatus(known, pr.headSha, pr.checks)
  const manual = isLocalStatus(known?.manual) ? known.manual : null
  const status = manual ?? auto
  const host = pr.url.includes('/merge_requests/') ? 'GitLab' : 'GitHub'
  const pick = (s: LocalStatus | null) => {
    setOpen(false)
    trigger.current?.focus()
    set.mutate(s)
  }
  const options: { value: LocalStatus | null; label: string; hint: string; tone: string | null }[] = [
    { value: null, label: 'Automatic', hint: STATUS_INFO[auto].label, tone: null },
    ...LOCAL_STATUSES.map((s) => ({ value: s, label: STATUS_INFO[s].label, hint: STATUS_INFO[s].hint, tone: STATUS_INFO[s].tone })),
  ]

  return (
    <span className="relative inline-flex">
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={`Your status, kept on this computer${manual ? ': set by you' : ''}. ${host} is not changed.`}
        onClick={() => setOpen(!open)}
        className="inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-xs font-semibold whitespace-nowrap"
        style={pill(STATUS_INFO[status].tone)}
      >
        {STATUS_INFO[status].label}
        {manual && <span className="font-normal opacity-75">· by you</span>}
        <ChevronDown className="size-3" aria-hidden />
      </button>
      <Menu open={open} setOpen={setOpen} trigger={trigger} label="Your status" className="top-full left-0 flex w-[19rem] flex-col gap-0.5">
        <span className="px-2.5 pt-1.5 pb-1 text-xs text-muted-foreground">Your status. Kept on this computer; {host} is not changed.</span>
        {options.map((o) => {
          const on = (manual ?? null) === o.value
          return (
            <button
              key={o.value ?? 'auto'}
              type="button"
              role="menuitemradio"
              aria-checked={on}
              onClick={() => pick(o.value)}
              className={cn(
                'flex min-h-9 w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left text-[0.8125rem] outline-none hover:bg-accent focus-visible:bg-accent',
                on && 'bg-muted font-semibold',
              )}
            >
              <span
                className={cn('size-2 shrink-0 rounded-full', !o.tone && 'border-2 border-muted-foreground')}
                style={o.tone ? { background: o.tone } : undefined}
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              <span className="shrink-0 text-xs font-normal text-muted-foreground">{o.hint}</span>
            </button>
          )
        })}
        {set.error && <span className="px-2.5 py-1 text-xs text-[var(--t-f)]">Not changed. {messageOf(set.error)}</span>}
      </Menu>
    </span>
  )
}
