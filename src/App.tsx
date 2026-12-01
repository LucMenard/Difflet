import { TitleBar } from '@/components/TitleBar'
import { ExplainPanel } from '@/features/explain/ExplainPanel'
import { PrList } from '@/features/list/PrList'
import { PrPane } from '@/features/pr/PrPane'
import { SettingsDialog } from '@/features/settings/SettingsDialog'
import { itemKey } from '@/lib/items'
import { useApp } from '@/lib/store'

function Empty() {
  return (
    <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
      Pick a pull request on the left.
    </div>
  )
}

export default function App() {
  const picked = useApp((s) => s.picked)
  const explaining = useApp((s) => s.explaining)
  const settingsOpen = useApp((s) => s.settingsOpen)

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-96 shrink-0 flex-col border-r" aria-label="Pull requests">
          <PrList />
        </aside>
        <main className="min-w-0 flex-1 overflow-y-auto">
          {picked ? <PrPane key={`${picked.connector}/${picked.repo}#${picked.number}`} id={picked} /> : <Empty />}
        </main>
        {picked && explaining && (
          // A new item starts the panel afresh
          <ExplainPanel key={`${picked.connector}/${picked.repo}#${picked.number} ${itemKey(explaining)}`} id={picked} item={explaining} />
        )}
      </div>
      {settingsOpen && <SettingsDialog />}
    </div>
  )
}
