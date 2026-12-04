import { useQuery } from '@tanstack/react-query'
import { getVersion } from '@tauri-apps/api/app'
import { Button } from '@/components/ui/button'
import { inTauri } from '@/lib/api'
import { openLink } from '@/lib/links'
import { canUpdate, useUpdates } from './updateStore'

const REPO_URL = 'https://github.com/LucMenard/Difflet'

/** Settings › Updates: the version you have, a check on demand, and whether to check when the app starts */
export function UpdateSettings() {
  const version = useQuery({ queryKey: ['app-version'], queryFn: () => (inTauri ? getVersion() : Promise.resolve('in a browser')), staleTime: Infinity })
  const status = useUpdates((s) => s.status)
  const auto = useUpdates((s) => s.auto)
  const setAuto = useUpdates((s) => s.setAuto)
  const check = useUpdates((s) => s.check)
  const install = useUpdates((s) => s.install)
  const busy = status.kind === 'checking' || status.kind === 'installing'

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">You have LeafDiff {version.data ?? ''}.</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" disabled={busy || !canUpdate} onClick={() => void check(true)}>
          {status.kind === 'checking' ? 'Checking…' : 'Check for updates'}
        </Button>
        {status.kind === 'upToDate' && <span className="text-sm text-muted-foreground">You have the latest version.</span>}
        {status.kind === 'error' && (
          <span role="alert" className="text-sm text-[var(--sev-high)]">
            {status.install ? 'The update failed' : "Couldn't check"}: {status.message}
          </span>
        )}
        {status.kind === 'available' && (
          <>
            <span className="text-sm">Version {status.update.version} is available.</span>
            <Button onClick={() => void install()}>Install and restart</Button>
            <button type="button" className="text-xs text-muted-foreground underline hover:text-foreground" onClick={() => openLink(`${REPO_URL}/releases/tag/v${status.update.version}`)}>
              What's new
            </button>
          </>
        )}
        {status.kind === 'installing' && <span className="text-sm text-muted-foreground">Downloading… {status.percent === null ? '' : `${status.percent}%`}</span>}
      </div>
      {!canUpdate && <p className="text-xs text-muted-foreground">A development build doesn't update itself.</p>}

      <label className="mt-2 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
        Check for updates when LeafDiff starts
      </label>
      <p className="pl-6 text-xs text-muted-foreground">When a new version is found, a band under the title bar offers to install it. Nothing is installed without you.</p>

      <p className="mt-3 text-xs text-muted-foreground">
        Checking asks github.com for the latest release, like opening its page would: GitHub sees your IP address, and nothing else is sent. Updates are verified against a
        signature before they are installed.
      </p>
    </div>
  )
}
