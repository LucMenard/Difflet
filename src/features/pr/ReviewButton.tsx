import { useEffect, useState } from 'react'
import { Mark, Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { messageOf } from '@/lib/api'
import { keyOf } from '@/lib/drag'
import { isActive, reviewWorkflows, useSettings, useWorkflows } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { useStartReview, type usePr } from './usePr'

/** "Review with Sprocket": the workflow chosen in Settings, or the one picked here when Sprocket offers several. */
export function ReviewButton({ state }: { state: ReturnType<typeof usePr> }) {
  const { detail, connected, busy, reviewing, runs } = state
  // A fix in the checkout would be read as the pull request's code: no review until it is pushed or discarded
  const fixing = !!state.fix.data
  const pr = detail.data
  const workflows = useWorkflows(connected)
  const settings = useSettings()
  const openSettings = useApp((s) => s.openSettings)
  const request = useApp((s) => s.reviewRequest)
  const start = useStartReview(pr, busy)
  const [picked, setWorkflow] = useState<string>('')
  // Why a review asked by a drop didn't start
  const [note, setNote] = useState<string | null>(null)

  const list = reviewWorkflows(workflows.data)
  const preferred = settings.data?.reviewWorkflow
  const workflow = picked || (list.find((w) => w.id === preferred) ?? list[0])?.id || ''
  const shownError = start.error ? messageOf(start.error) : note

  const begin = (id: string) => {
    setNote(null)
    start.mutate(id, {
      onError: (e) => {
        const kind = (e as { kind?: string }).kind
        if (kind === 'noClone') openSettings('repositories')
      },
    })
  }

  // A review asked by dropping the pull request on a workflow. It waits until the workflows offered are known, is
  // taken once, and starts under the same rules as a click.
  const asked = !!pr && request?.key === keyOf(pr)
  const known = !connected || (!runs.isPending && !workflows.isPending && !state.fix.isPending)
  useEffect(() => {
    if (!pr || !asked || !known) return
    const id = useApp.getState().takeReview(pr)
    if (!id || !connected) return
    // The request comes from outside this component (a drop elsewhere in the window): answering it here is the point
    /* eslint-disable react/set-state-in-effect */
    if (pr.state !== 'OPEN') setNote('This pull request is closed: there is nothing to review.')
    else if (fixing) setNote('A fix is going or waiting on this pull request: push or discard it first.')
    else if (busy || start.isPending) setNote(reviewing || start.isPending ? 'A review is already running on this pull request.' : 'An agent is already working on this pull request.')
    else if (!list.some((w) => w.id === id)) setNote('Sprocket no longer offers this workflow.')
    else {
      // Whether a review is running is asked from Sprocket now: what was read up to a minute ago doesn't count, as
      // another window (Sprocket's, Tracket's) may have started one since
      void runs.refetch().then((fresh) => {
        const app = useApp.getState()
        // Not for a pull request you have left in the meantime
        if (!app.picked || keyOf(app.picked) !== keyOf(pr)) return
        if (fresh.isError) setNote("Sprocket didn't say whether a review is already running here, so none was started.")
        else if (fresh.data?.some(isActive)) setNote('An agent is already working on this pull request.')
        else {
          setWorkflow(id)
          begin(id)
        }
      })
    }
    /* eslint-enable react/set-state-in-effect */
    // Once per request: what it reads is current when the request is taken
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, known])

  if (!connected) {
    return (
      <Button variant="ghost" size="sm" onClick={() => openSettings('accounts')}>
        <Mark /> Connect Sprocket
      </Button>
    )
  }

  return (
    <div className="relative flex items-center gap-1">
      {list.length > 1 && (
        <select
          aria-label="Review workflow"
          value={workflow}
          onChange={(e) => setWorkflow(e.target.value)}
          className="h-8 max-w-48 rounded-[10px] border border-transparent bg-background px-2 text-xs"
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
        disabled={busy || fixing || start.isPending || !workflow || pr?.state !== 'OPEN'}
        title={
          list.length === 0
            ? 'Sprocket offers no workflow for pull requests'
            : reviewing
              ? 'A review is running'
              : fixing
                ? 'A fix is going or waiting on this pull request: push or discard it first'
                : busy
                  ? 'An agent is working on this pull request'
                  : undefined
        }
        onClick={() => workflow && begin(workflow)}
      >
        {start.isPending ? <Spinner /> : <Mark />}
        {reviewing ? 'Reviewing…' : start.isPending ? 'Starting…' : 'Review with Sprocket'}
      </Button>
      {shownError && (
        <div role="alert" className="absolute top-10 right-0 z-10 w-80 rounded-[14px] bg-popover p-3 text-xs shadow-float">
          <p>{shownError}</p>
          <div className="mt-2 flex justify-end gap-2">
            {shownError.includes('Settings') && (
              <Button size="xs" variant="outline" onClick={() => openSettings('repositories')}>
                Settings
              </Button>
            )}
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                start.reset()
                setNote(null)
              }}
            >
              Close
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
