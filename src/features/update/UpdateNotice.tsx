import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { canUpdate, useUpdates } from './updateStore'

/**
 * A band under the title bar when a new version is on GitHub. Unless turned off in Settings, LeafDiff checks once a
 * few seconds after it starts; Settings › Updates checks on demand. Nothing is installed without a click.
 */
export function UpdateNotice() {
  const status = useUpdates((s) => s.status)
  const dismissed = useUpdates((s) => s.dismissed)
  const dismiss = useUpdates((s) => s.dismiss)
  const install = useUpdates((s) => s.install)

  useEffect(() => {
    if (!canUpdate || !useUpdates.getState().auto) return
    const id = window.setTimeout(() => void useUpdates.getState().check(false), 5000)
    return () => window.clearTimeout(id)
  }, [])

  // A failed check is shown in Settings, where it was asked; a failed install here, where it started
  const visible =
    status.kind === 'installing' ||
    (status.kind === 'available' && status.update.version !== dismissed) ||
    (status.kind === 'error' && status.install === true)
  if (!visible) return null

  return (
    <div role="status" className="pop flex shrink-0 flex-wrap items-center gap-3 rounded-[16px] bg-card px-[1.125rem] py-2 text-sm">
      {status.kind === 'available' && (
        <>
          <span>LeafDiff {status.update.version} is available.</span>
          <Button size="sm" className="ml-auto" onClick={() => void install()}>
            Install and restart
          </Button>
          <Button size="sm" variant="ghost" onClick={dismiss}>
            Later
          </Button>
        </>
      )}
      {status.kind === 'installing' && <span>Installing the update{status.percent !== null ? ` (${status.percent}%)` : ''}…</span>}
      {status.kind === 'error' && (
        <>
          <span className="text-[var(--sev-high)]">The update failed: {status.message}</span>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={dismiss}>
            Dismiss
          </Button>
        </>
      )}
    </div>
  )
}
