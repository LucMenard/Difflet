import { useMutation, useQueryClient } from '@tanstack/react-query'
import { open as pickFolder } from '@tauri-apps/plugin-dialog'
import { FolderGit2, KeyRound, ListChecks, Palette, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { DEFAULT_EXPLAIN_AGENT } from '@/features/explain/ExplainPanel'
import { api, inTauri, messageOf } from '@/lib/api'
import { openLink } from '@/lib/links'
import { useGitHubSession, useRepos, useSettings, useSprocketSession, useWorkflows } from '@/lib/queries'
import { useApp } from '@/lib/store'
import { setTheme, useTheme, type ThemePreference } from '@/lib/theme'
import { cn } from '@/lib/utils'

const SECTIONS = [
  { id: 'accounts', label: 'Accounts', icon: KeyRound },
  { id: 'repositories', label: 'Repositories', icon: FolderGit2 },
  { id: 'reviews', label: 'Reviews', icon: ListChecks },
  { id: 'appearance', label: 'Appearance', icon: Palette },
] as const

const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new'

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">{children}</h3>
}

function Problem({ error }: { error: unknown }) {
  if (!error) return null
  return <p className="text-sm text-[var(--sev-high)]">{messageOf(error)}</p>
}

function GitHubAccount() {
  const session = useGitHubSession()
  const queryClient = useQueryClient()
  const [token, setToken] = useState('')
  const unpick = useApp((s) => s.unpick)
  /** Another account (or none): nothing read with the last one stays on screen */
  const forgetAccount = () => {
    unpick()
    for (const key of ['prs', 'pr', 'files', 'runs', 'findings', 'dismissed', 'item-questions', 'question']) queryClient.removeQueries({ queryKey: [key] })
  }
  const signIn = useMutation({
    mutationFn: () => api.githubSignIn(token),
    onSuccess: (user) => {
      setToken('')
      forgetAccount()
      queryClient.setQueryData(['github-session'], user)
    },
  })
  const signOut = useMutation({
    mutationFn: api.githubSignOut,
    onSuccess: () => {
      forgetAccount()
      queryClient.setQueryData(['github-session'], null)
    },
  })
  return (
    <div className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex items-center gap-2">
        <span className="font-medium">GitHub</span>
        <span className="text-xs text-muted-foreground">
          {session.data ? `Signed in as ${session.data.login} · token in Windows Credential Manager` : 'Not signed in'}
        </span>
        {session.data && (
          <Button className="ml-auto" size="sm" variant="outline" disabled={signOut.isPending} onClick={() => signOut.mutate()}>
            Sign out
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        A fine-grained token for the repositories you review, with <strong>Pull requests: Read and write</strong>,{' '}
        <strong>Contents: Read</strong> and <strong>Metadata: Read</strong>. Add <strong>Commit statuses: Read</strong> to see
        checks.{' '}
        <button type="button" className="text-[var(--action)] underline-offset-2 hover:underline" onClick={() => openLink(TOKEN_PAGE)}>
          Make one on GitHub
        </button>
      </p>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          signIn.mutate()
        }}
      >
        <Input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={session.data ? 'Paste a new token to replace it' : 'github_pat_…'}
          aria-label="GitHub token"
          autoComplete="off"
        />
        <Button type="submit" disabled={!token.trim() || signIn.isPending}>
          {signIn.isPending && <Spinner />} Save
        </Button>
      </form>
      <Problem error={signIn.error ?? signOut.error ?? (session.data ? null : session.error)} />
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
    <div className="flex flex-col gap-3 rounded-lg border p-4">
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
  const queryClient = useQueryClient()
  const [repo, setRepo] = useState('')
  const [folder, setFolder] = useState('')
  const link = useMutation({
    mutationFn: () => api.repoLink(repo, folder),
    onSuccess: () => {
      setRepo('')
      setFolder('')
      void queryClient.invalidateQueries({ queryKey: ['repos'] })
    },
  })
  const unlink = useMutation({
    mutationFn: (r: string) => api.repoUnlink(r),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['repos'] }),
  })
  const browse = async () => {
    if (!inTauri) return
    const picked = await pickFolder({ directory: true, title: 'The clone of this repository' })
    if (typeof picked === 'string') setFolder(picked)
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Agents read a pull request in a checkout of it, made as a git worktree of your clone at{' '}
        <code className="text-xs">.claude\worktrees\pr-&lt;number&gt;</code>. Link each repository to its clone on this computer.
      </p>
      <div className="overflow-hidden rounded-lg border">
        {(repos.data ?? []).map((r) => (
          <div key={r.repo} className="flex items-center gap-3 border-b px-3 py-2 last:border-b-0">
            <span className="font-mono text-sm">{r.repo}</span>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{r.folder}</span>
            <Button size="xs" variant="ghost" onClick={() => unlink.mutate(r.repo)}>
              Remove
            </Button>
          </div>
        ))}
        {repos.data?.length === 0 && <p className="px-3 py-2 text-sm text-muted-foreground">No repository linked yet.</p>}
      </div>
      <form
        className="grid grid-cols-[12rem_1fr_auto_auto] gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          link.mutate()
        }}
      >
        <Input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/name" aria-label="Repository" />
        <Input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="C:\src\name" aria-label="Clone folder" />
        <Button type="button" variant="outline" onClick={() => void browse()}>
          Browse…
        </Button>
        <Button type="submit" disabled={!repo.trim() || !folder.trim() || link.isPending}>
          {link.isPending && <Spinner />} Link
        </Button>
      </form>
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
    mutationFn: ({ key, value }: { key: 'reviewWorkflow' | 'explainAgent'; value: string | null }) => api.setSetting(key, value),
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
          className="h-8 max-w-sm rounded-md border bg-background px-2 text-sm"
        >
          <option value="">The first Sprocket offers</option>
          {(workflows.data ?? []).map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">What Review with Sprocket starts. Sprocket offers the workflows marked for pull requests.</p>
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

function Appearance() {
  const theme = useTheme()
  const options: [ThemePreference, string][] = [
    ['system', 'System'],
    ['light', 'Light'],
    ['dark', 'Dark'],
  ]
  return (
    <div role="radiogroup" aria-label="Theme" className="flex self-start rounded-md bg-muted p-0.5">
      {options.map(([value, label]) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={theme === value}
          onClick={() => setTheme(value)}
          className={cn('rounded px-3 py-1 text-sm text-muted-foreground', theme === value && 'bg-background text-foreground shadow-sm')}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

export function SettingsDialog() {
  const section = useApp((s) => s.settingsSection)
  const openSettings = useApp((s) => s.openSettings)
  const close = useApp((s) => s.closeSettings)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  return (
    <div className="fixed inset-0 top-9 z-50 flex items-start justify-center bg-black/40 px-4 pt-12 pb-4" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div role="dialog" aria-modal="true" aria-labelledby="settings-title" className="flex h-[40rem] max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-xl border bg-background shadow-2xl">
        <div className="flex items-center border-b px-4 py-3">
          <h2 id="settings-title" className="text-sm font-semibold">
            Settings
          </h2>
          <Button className="ml-auto" variant="ghost" size="icon-sm" aria-label="Close settings" onClick={close}>
            <X className="size-4" />
          </Button>
        </div>
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Settings sections" className="flex w-48 shrink-0 flex-col gap-0.5 border-r p-2">
            {SECTIONS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-current={section === id ? 'page' : undefined}
                onClick={() => openSettings(id)}
                className={cn('flex h-8 items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground', section === id && 'bg-accent font-medium text-foreground')}
              >
                <Icon className="size-4" /> {label}
              </button>
            ))}
          </nav>
          <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">
            <Heading>{SECTIONS.find((s) => s.id === section)?.label}</Heading>
            {section === 'accounts' && (
              <>
                <GitHubAccount />
                <SprocketAccount />
              </>
            )}
            {section === 'repositories' && <Repositories />}
            {section === 'reviews' && <Reviews />}
            {section === 'appearance' && <Appearance />}
          </div>
        </div>
      </div>
    </div>
  )
}
