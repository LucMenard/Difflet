// Reading what Sprocket's agents ask: which pull request it is, and what to say of it.
import type { Connector, PendingApproval, PrId } from './api.ts'

/** The host and port of a connector, as Sprocket tells hosts apart (`gitlab.acme.net:8443`) */
function authority(connector: Connector): string {
  const url = new URL(connector.web)
  return url.port ? `${url.hostname}:${url.port}` : url.hostname
}

/**
 * The pull request of Sprocket's key for it: `acme/shop#412` on github.com, `gitlab.acme.net/group/project#9` on any
 * other host. Sprocket keeps the repository in lower case, so that is what comes back.
 */
export function prFromKey(key: string, connectors: Connector[]): PrId | null {
  const github = (c: Connector) => c.kind === 'github' && new URL(c.web).hostname === 'github.com'
  // A host with its own prefix first: github.com's key has none, so any key would fit it
  const ordered = [...connectors].sort((a, b) => Number(github(a)) - Number(github(b)))
  for (const connector of ordered) {
    const prefix = github(connector) ? '' : `${authority(connector)}/`
    if (!key.startsWith(prefix)) continue
    const found = /^(.+)#(\d+)$/.exec(key.slice(prefix.length))
    if (found) return { connector: connector.id, repo: found[1], number: Number(found[2]) }
  }
  return null
}

function words(id: string): string {
  const text = id.replace(/[_-]+/g, ' ').trim()
  return text ? text[0].toUpperCase() + text.slice(1) : 'An agent'
}

/** The agent's step, as a name: `code_review` is "Code review" */
export function whoAsks(a: PendingApproval): string {
  return words((a.stepId ?? '').replace(/~you$/, ''))
}

/** What the agent wants to run, in one line */
export function whatItRuns(a: PendingApproval): string {
  if (a.kind !== 'tool') return a.summary
  const input = a.input ?? {}
  for (const key of ['command', 'file_path', 'pattern', 'url', 'query', 'description']) {
    const value = input[key]
    if (typeof value === 'string' && value) return value
  }
  return a.summary
}

export function titleOf(a: PendingApproval): string {
  return a.kind === 'tool' ? `${whoAsks(a)} asks permission to use ${a.toolName ?? 'a tool'}` : `${whoAsks(a)} waits for you`
}

/** What is waiting for a person: a decision held for undo no longer is */
export function waiting(approvals: PendingApproval[]): PendingApproval[] {
  return approvals.filter((a) => !a.held)
}
