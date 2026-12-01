import { useState } from 'react'
import { Mark, Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { messageOf } from '@/lib/api'
import { useSettings, useWorkflows } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { useStartReview, type usePr } from './usePr'

/** "Review with Sprocket": the workflow chosen in Settings, or the one picked here when Sprocket offers several. */
export function ReviewButton({ state }: { state: ReturnType<typeof usePr> }) {
  const { detail, connected, busy } = state
  const pr = detail.data
  const workflows = useWorkflows(connected)
  const settings = useSettings()
  const openSettings = useApp((s) => s.openSettings)
  const start = useStartReview(pr, busy)
  const [picked, setWorkflow] = useState<string>('')

  const list = workflows.data ?? []
  const preferred = settings.data?.reviewWorkflow
  const workflow = picked || (list.find((w) => w.id === preferred) ?? list[0])?.id || ''
  const shownError = start.error ? messageOf(start.error) : null

  if (!connected) {
    return (
      <Button variant="ghost" size="sm" onClick={() => openSettings('accounts')}>
        <Mark /> Connect Sprocket
      </Button>
    )
  }

  const go = () => {
    if (!workflow) return
    start.mutate(workflow, {
      onError: (e) => {
        const kind = (e as { kind?: string }).kind
        if (kind === 'noClone') openSettings('repositories')
      },
    })
  }

  return (
    <div className="relative flex items-center gap-1">
      {list.length > 1 && (
        <select
          aria-label="Review workflow"
          value={workflow}
          onChange={(e) => setWorkflow(e.target.value)}
          className="h-8 max-w-48 rounded-md border bg-background px-2 text-xs"
        >
          {list.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      )}
      <Button
        variant="outline"
        size="sm"
        disabled={busy || start.isPending || !workflow || pr?.state !== 'OPEN'}
        title={list.length === 0 ? 'Sprocket offers no workflow for pull requests' : busy ? 'A review is running' : undefined}
        onClick={go}
      >
        {start.isPending ? <Spinner /> : <Mark />}
        {busy ? 'Reviewing…' : start.isPending ? 'Starting…' : 'Review with Sprocket'}
      </Button>
      {shownError && (
        <div role="alert" className="absolute top-9 right-0 z-10 w-80 rounded-md border bg-popover p-3 text-xs shadow-md">
          <p>{shownError}</p>
          <div className="mt-2 flex justify-end gap-2">
            {shownError.includes('Settings') && (
              <Button size="xs" variant="outline" onClick={() => openSettings('repositories')}>
                Settings
              </Button>
            )}
            <Button size="xs" variant="ghost" onClick={() => start.reset()}>
              Close
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
