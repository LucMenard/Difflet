import { useMutation, useQueryClient } from '@tanstack/react-query'
import { open as pickFolder } from '@tauri-apps/plugin-dialog'
import { Code, Download, FolderGit2, KeyRound, ListChecks, Palette, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { DEFAULT_EXPLAIN_AGENT } from '@/features/explain/useAsk'
import { UpdateSettings } from '@/features/update/UpdateSettings'
import { CodeColoursSettings } from './CodeColoursSettings'
import { Choice, Row } from './rows'
import { api, inTauri, messageOf, type Connector, type ConnectorKind } from '@/lib/api'
import { openLink } from '@/lib/links'
import { fixWorkflows, reviewWorkflows, useConnectors, useRepos, useSettings, useSprocketSession, useWorkflows } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { CODE_SIZES, setCodeSize, setTextSize, TEXT_SIZES, useCodeSize, useTextSize, type CodeSize } from '@/lib/textSize'
import { setTheme, useTheme, type ThemePreference } from '@/lib/theme'
import { useLayout } from '@/lib/layout'
import { cn } from '@/lib/utils'

const SECTIONS = [
  { id: 'accounts', label: 'Accounts', icon: KeyRound },
  { id: 'repositories', label: 'Repositories', icon: FolderGit2 },
  { id: 'reviews', label: 'Reviews', icon: ListChecks },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'colours', label: 'Code colours', icon: Code },
  { id: 'updates', label: 'Updates', icon: Download },
] as const

function Problem({ error }: { error: unknown }) {
  if (!error) return null
  return <p className="text-sm text-[var(--sev-high)]">{messageOf(error)}</p>
}

type Provider = 'github' | 'ghe' | 'gitlab' | 'gitlab-self'

const PROVIDERS: { id: Provider; label: string; kind: ConnectorKind; hosted: string | null }[] = [
  { id: 'github', label: 'GitHub', kind: 'github', hosted: 'https://github.com' },
  { id: 'ghe', label: 'GitHub Enterprise', kind: 'github', hosted: null },
  { id: 'gitlab', label: 'GitLab', kind: 'gitlab', hosted: 'https://gitlab.com' },
  { id: 'gitlab-self', label: 'GitLab, self-hosted', kind: 'gitlab', hosted: null },
]

/** Where to make a token, and what it needs, on each kind of host */
function TokenHelp({ provider, web }: { provider: Provider; web: string | null }) {
  const base = web?.replace(/\/+$/, '')
  const page = !base
    ? null
    : provider === 'github'
      ? `${base}/settings/personal-access-tokens/new`
      : provider === 'ghe'
        ? `${base}/settings/tokens/new`
        : `${base}/-/user_settings/personal_access_tokens`
  return (
    <p className="text-xs text-muted-foreground">
      {provider === 'github' && (
        <>
          A fine-grained token for the repositories you review, with <strong>Pull requests: Read and write</strong>,{' '}
          <strong>Contents: Read</strong> and <strong>Metadata: Read</strong>, and <strong>Commit statuses: Read</strong> for checks. A
          classic token with the <strong>repo</strong> scope works too.
        </>
      )}
      {provider === 'ghe' && (
        <>
          A classic token (Settings › Developer settings › Personal access tokens › Tokens (classic)) with the{' '}
          <strong>repo</strong> scope. If your organization uses SAML single sign-on, authorize the token for it after making
          it.
        </>
      )}
      {(provider === 'gitlab' || provider === 'gitlab-self') && (
        <>
          A personal access token with the <strong>api</strong> scope, to post your reviews; <strong>read_api</strong> is
          enough to read only.
        </>
      )}{' '}
      Clones are fetched with your own git credentials, not this token.{' '}
      {page && /^https:\/\//.test(page) && (
        <button type="button" className="text-[var(--action)] underline-offset-2 hover:underline" onClick={() => openLink(page)}>
          Make one
        </button>
      )}
    </p>
  )
}

function ConnectorRow({ connector }: { connector: Connector }) {
  const queryClient = useQueryClient()
  const unpick = useApp((s) => s.unpick)
  const picked = useApp((s) => s.picked)
  const [token, setToken] = useState('')
  const [replacing, setReplacing] = useState(false)
  const replace = useMutation({
    mutationFn: () => api.connectorSetToken(connector.id, token),
    onSuccess: () => {
      setToken('')
      setReplacing(false)
      void queryClient.invalidateQueries({ queryKey: ['prs'] })
    },
  })
  const remove = useMutation({
    mutationFn: () => api.connectorRemove(connector.id),
    onSuccess: () => {
      if (picked?.connector === connector.id) unpick()
      void queryClient.invalidateQueries({ queryKey: ['connectors'] })
      void queryClient.invalidateQueries({ queryKey: ['prs'] })
      void queryClient.invalidateQueries({ queryKey: ['repos'] })
    },
  })
  return (
    <div className="flex flex-col gap-2 border-b px-3 py-2.5 last:border-b-0">
      <div className="flex items-center gap-2">
        <span className="font-medium">{connector.name}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {connector.login} · {connector.web}
        </span>
        <Button size="xs" variant="ghost" onClick={() => setReplacing((r) => !r)}>
          New token
        </Button>
        <Button size="xs" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate()}>
          Remove
        </Button>
      </div>
      {replacing && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            replace.mutate()
          }}
        >
          <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="The new token" aria-label={`New token for ${connector.name}`} autoComplete="off" />
          <Button type="submit" size="sm" disabled={!token.trim() || replace.isPending}>
            {replace.isPending && <Spinner />} Save
          </Button>
        </form>
      )}
      <Problem error={replace.error ?? remove.error} />
    </div>
  )
}

function Connectors() {
  const connectors = useConnectors()
  const queryClient = useQueryClient()
  const [provider, setProvider] = useState<Provider>('github')
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [token, setToken] = useState('')
  const chosen = PROVIDERS.find((p) => p.id === provider)!
  const add = useMutation({
    mutationFn: () => api.connectorAdd({ kind: chosen.kind, name: name.trim() || null, address: chosen.hosted ?? address, token }),
    onSuccess: () => {
      setToken('')
      setAddress('')
      setName('')
      void queryClient.invalidateQueries({ queryKey: ['connectors'] })
      void queryClient.invalidateQueries({ queryKey: ['prs'] })
    },
  })
  const typedWeb = chosen.hosted ?? (address.trim() ? (address.includes('://') ? address.trim() : `https://${address.trim()}`) : null)
  const list = connectors.data ?? []
  return (
    <div className="flex flex-col gap-3 rounded-[14px] bg-muted p-4">
      <div className="flex items-center gap-2">
        <span className="font-medium">Connectors</span>
        <span className="text-xs text-muted-foreground">Where your pull requests live. Tokens stay in Windows Credential Manager.</span>
      </div>
      {list.length > 0 && (
        <div className="overflow-hidden rounded-[12px] bg-card">
          {list.map((c) => (
            <ConnectorRow key={c.id} connector={c} />
          ))}
        </div>
      )}
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          add.mutate()
        }}
      >
        <div role="radiogroup" aria-label="Host" className="flex flex-wrap gap-1 self-start rounded-md bg-muted p-0.5">
          {PROVIDERS.map((p) => (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={provider === p.id}
              onClick={() => setProvider(p.id)}
              className={cn('rounded px-2.5 py-1 text-xs font-medium text-muted-foreground', provider === p.id && 'bg-background text-foreground shadow-sm')}
            >
              {p.label}
            </button>
          ))}
        </div>
        {!chosen.hosted && (
          <Input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder={chosen.kind === 'github' ? 'github.mycompany.com, or mycompany.ghe.com' : 'gitlab.mycompany.com'}
            aria-label="Host address"
          />
        )}
        <div className="grid grid-cols-[12rem_1fr_auto] gap-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={`Name (${chosen.label})`} aria-label="Connector name" maxLength={60} />
          <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Token" aria-label="Token" autoComplete="off" />
          <Button type="submit" disabled={!token.trim() || (!chosen.hosted && !address.trim()) || add.isPending}>
            {add.isPending && <Spinner />} Connect
          </Button>
        </div>
        <TokenHelp provider={provider} web={typedWeb} />
      </form>
      <Problem error={add.error} />
    </div>
  )
}

function SprocketAccount() {
  const session = useSprocketSession()
  const queryClient = useQueryClient()
  const [typed, setAddress] = useState<string | null>(null)
  const address = typed ?? session.data?.address ?? '127.0.0.1:47821'
  const [token, setToken] = useState('')
  const signIn = useMutation({
    mutationFn: () => api.sprocketSignIn(address, token.trim() || null),
    onSuccess: (s) => {
      setToken('')
      queryClient.setQueryData(['sprocket-session'], s)
      void queryClient.invalidateQueries({ queryKey: ['workflows'] })
      void queryClient.invalidateQueries({ queryKey: ['runs'] })
    },
  })
  const signOut = useMutation({
    mutationFn: api.sprocketSignOut,
    onSuccess: () => queryClient.setQueryData(['sprocket-session'], null),
  })
  const s = session.data
  const status = !s ? 'Not connected' : s.reachable ? `Connected · ${s.address}${s.version ? ` · ${s.version}` : ''}${s.agentsReady ? '' : ' · agents not ready'}` : `Not answering · ${s.message ?? s.address}`
  return (
    <div className="flex flex-col gap-3 rounded-[14px] bg-muted p-4">
      <div className="flex items-center gap-2">
        <span className="font-medium">Sprocket</span>
        <span className="text-xs text-muted-foreground">{status}</span>
        {s && (
          <Button className="ml-auto" size="sm" variant="outline" disabled={signOut.isPending} onClick={() => signOut.mutate()}>
            Disconnect
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Runs the review agents. Its address and token are in Sprocket › Integrations; on this computer the token is found on its own.
      </p>
      <form
        className="grid grid-cols-[1fr_1fr_auto] gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          signIn.mutate()
        }}
      >
        <Input value={address} onChange={(e) => setAddress(e.target.value)} aria-label="Sprocket's address" />
        <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Token (optional here)" aria-label="Sprocket's token" autoComplete="off" />
        <Button type="submit" disabled={signIn.isPending}>
          {signIn.isPending && <Spinner />} Connect
        </Button>
      </form>
      <Problem error={signIn.error ?? signOut.error} />
    </div>
  )
}

function Repositories() {
  const repos = useRepos()
  const connectors = useConnectors()
  const queryClient = useQueryClient()
  const list = connectors.data ?? []
  const [chosen, setConnector] = useState<string | null>(null)
  const connector = chosen ?? list[0]?.id ?? ''
  const [repo, setRepo] = useState('')
  const [folder, setFolder] = useState('')
  const link = useMutation({
    mutationFn: () => api.repoLink(connector, repo, folder),
    onSuccess: () => {
      setRepo('')
      setFolder('')
      void queryClient.invalidateQueries({ queryKey: ['repos'] })
    },
  })
  const unlink = useMutation({
    mutationFn: (r: { connector: string; repo: string }) => api.repoUnlink(r.connector, r.repo),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['repos'] }),
  })
  const browse = async () => {
    if (!inTauri) return
    const picked = await pickFolder({ directory: true, title: 'The clone of this repository' })
    if (typeof picked === 'string') setFolder(picked)
  }
  const nameOf = (id: string) => list.find((c) => c.id === id)?.name ?? 'Removed connector'
  const kind = list.find((c) => c.id === connector)?.kind
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Agents read a pull request in a checkout of it, made as a git worktree of your clone at{' '}
        <code className="text-xs">.claude\worktrees\pr-&lt;number&gt;</code>. Link each repository to its clone on this computer.
      </p>
      <div className="overflow-hidden rounded-[14px] bg-muted">
        {(repos.data ?? []).map((r) => (
          <div key={`${r.connector}/${r.repo}`} className="flex items-center gap-3 border-b px-3 py-2 last:border-b-0">
            <span className="font-mono text-sm">{r.repo}</span>
            {list.length > 1 && <span className="text-xs text-muted-foreground">{nameOf(r.connector)}</span>}
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{r.folder}</span>
            <Button size="xs" variant="ghost" onClick={() => unlink.mutate(r)}>
              Remove
            </Button>
          </div>
        ))}
        {repos.data?.length === 0 && <p className="px-3 py-2 text-sm text-muted-foreground">No repository linked yet.</p>}
      </div>
      {list.length === 0 ? (
        <p className="text-sm text-muted-foreground">Add a connector in Accounts first.</p>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            link.mutate()
          }}
        >
          <div className="grid grid-cols-[auto_14rem_1fr] gap-2">
            <select
              aria-label="Connector"
              value={connector}
              onChange={(e) => setConnector(e.target.value)}
              className="h-8 rounded-[10px] border border-transparent bg-background px-2 text-sm"
            >
              {list.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <Input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder={kind === 'gitlab' ? 'group/project' : 'owner/name'} aria-label="Repository" />
            <Input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="C:\src\name" aria-label="Clone folder" />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => void browse()}>
              Browse…
            </Button>
            <Button type="submit" disabled={!connector || !repo.trim() || !folder.trim() || link.isPending}>
              {link.isPending && <Spinner />} Link
            </Button>
          </div>
        </form>
      )}
      <Problem error={link.error ?? unlink.error} />
    </div>
  )
}

function Reviews() {
  const settings = useSettings()
  const sprocket = useSprocketSession()
  const workflows = useWorkflows(!!sprocket.data?.reachable)
  const queryClient = useQueryClient()
  const [typed, setAgent] = useState<string | null>(null)
  const agent = typed ?? settings.data?.explainAgent ?? ''
  const save = useMutation({
    mutationFn: ({ key, value }: { key: 'reviewWorkflow' | 'explainAgent' | 'fixWorkflow'; value: string | null }) => api.setSetting(key, value),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['settings'] }),
  })
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Label htmlFor="review-workflow">Review workflow</Label>
        <select
          id="review-workflow"
          value={settings.data?.reviewWorkflow ?? ''}
          onChange={(e) => save.mutate({ key: 'reviewWorkflow', value: e.target.value || null })}
          className="h-8 max-w-sm rounded-[10px] border border-transparent bg-background px-2 text-sm"
        >
          <option value="">The first Sprocket offers</option>
          {reviewWorkflows(workflows.data).map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">What Review with Sprocket starts. Sprocket offers the workflows marked for pull requests.</p>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="fix-workflow">Fix workflow</Label>
        <select
          id="fix-workflow"
          value={settings.data?.fixWorkflow ?? ''}
          onChange={(e) => save.mutate({ key: 'fixWorkflow', value: e.target.value || null })}
          disabled={fixWorkflows(workflows.data).length === 0}
          className="h-8 max-w-sm rounded-[10px] border border-transparent bg-background px-2 text-sm"
        >
          <option value="">{fixWorkflows(workflows.data).length === 0 ? 'None offered' : 'The first Sprocket offers'}</option>
          {fixWorkflows(workflows.data).map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">
          What Fix starts on a finding or a thread: a workflow of Sprocket that is both offered on pull requests and runs what you ask. Its agent changes the checkout only. You read
          the change in LeafDiff, and LeafDiff pushes it when you say so. Without such a workflow, there is no Fix.
        </p>
      </div>
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          save.mutate({ key: 'explainAgent', value: agent.trim() || null })
        }}
      >
        <Label htmlFor="explain-agent">Agent that explains</Label>
        <div className="flex max-w-sm gap-2">
          <Input id="explain-agent" value={agent} onChange={(e) => setAgent(e.target.value)} placeholder={DEFAULT_EXPLAIN_AGENT} />
          <Button type="submit" variant="outline" disabled={save.isPending}>
            Save
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          A Sprocket agent type, asked about threads, files and lines. A finding is explained by the agent type that found it. Either way it
          only reads.
        </p>
      </form>
      <Problem error={save.error} />
    </div>
  )
}

/** A setting as the V3 card draws it: its name and what it does, the choice on the right */
function Row({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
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
function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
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

function Appearance() {
  const theme = useTheme()
  const textSize = useTextSize()
  const codeSize = useCodeSize()
  const closedView = useLayout((s) => s.closedView)
  const setClosedView = useLayout((s) => s.setClosedView)
  const diffMode = useLayout((s) => s.diffMode)
  const setDiffMode = useLayout((s) => s.setDiffMode)
  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-[0.8125rem] leading-[1.55] text-muted-foreground">How LeafDiff looks and opens on this computer.</p>
      <Row label="Theme" hint="Dark, light, or as Windows is set">
        <Choice<ThemePreference>
          label="Theme"
          value={theme}
          options={[
            ['system', 'System'],
            ['light', 'Light'],
            ['dark', 'Dark'],
          ]}
          onChange={setTheme}
        />
      </Row>
      <Row label="Text size" hint="Everything in the app: lists, comments, buttons. Ctrl + and Ctrl − from anywhere">
        <Choice label="Text size" value={textSize} options={TEXT_SIZES} onChange={setTextSize} />
      </Row>
      <Row label="Code size" hint="Diff lines and file paths, in pixels">
        <Choice
          label="Code size"
          value={String(codeSize)}
          options={CODE_SIZES.map((n) => [String(n), String(n)])}
          onChange={(v) => setCodeSize(Number(v) as CodeSize)}
        />
      </Row>
      <Row label="When no pull request is open" hint="What Reviews shows">
        <Choice
          label="When no pull request is open"
          value={closedView}
          options={[
            ['board', 'Board'],
            ['list', 'Wide list'],
          ]}
          onChange={setClosedView}
        />
      </Row>
      <Row label="Diff layout" hint="When you open the Files tab">
        <Choice
          label="Diff layout"
          value={diffMode}
          options={[
            ['one', 'One file'],
            ['all', 'All files'],
          ]}
          onChange={setDiffMode}
        />
      </Row>
    </div>
  )
}

export function SettingsDialog() {
  const section = useApp((s) => s.settingsSection)
  const openSettings = useApp((s) => s.openSettings)
  const close = useApp((s) => s.closeSettings)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !useApp.getState().paletteOpen && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  return (
    <div className="fade fixed inset-0 top-[var(--chrome)] z-50 flex items-start justify-center bg-scrim px-4 pt-8 pb-4" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div role="dialog" aria-modal="true" aria-labelledby="settings-title" className="pop flex h-[40rem] max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-[22px] bg-card shadow-float">
        {/* The V3 settings card: its sections on a tinted side, the section on the panel */}
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Settings sections" className="flex w-[12.5rem] shrink-0 flex-col gap-0.5 bg-[color-mix(in_srgb,var(--raise)_60%,var(--panel))] px-2.5 py-5">
            <h2 id="settings-title" className="px-2.5 pb-3 text-base font-semibold">
              Settings
            </h2>
            {SECTIONS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-current={section === id ? 'page' : undefined}
                onClick={() => openSettings(id)}
                className={cn(
                  'flex h-9 items-center gap-2 rounded-[10px] px-2.5 text-left text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:bg-accent',
                  section === id && 'bg-card font-semibold text-foreground shadow-[inset_0_0_0_1px_var(--line)] hover:bg-card',
                )}
              >
                <Icon className="size-4" /> {label}
              </button>
            ))}
          </nav>
          <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto px-[1.375rem] pt-5 pb-[1.375rem]">
            <div className="flex items-center gap-2.5">
              <h3 className="flex-1 text-base font-semibold">{SECTIONS.find((s) => s.id === section)?.label}</h3>
              <Button variant="ghost" size="icon" aria-label="Close settings" onClick={close}>
                <X className="size-4" />
              </Button>
            </div>
            {section === 'accounts' && (
              <>
                <Connectors />
                <SprocketAccount />
              </>
            )}
            {section === 'repositories' && <Repositories />}
            {section === 'reviews' && <Reviews />}
            {section === 'appearance' && <Appearance />}
            {section === 'colours' && <CodeColoursSettings />}
            {section === 'updates' && <UpdateSettings />}
          </div>
        </div>
      </div>
    </div>
  )
}
