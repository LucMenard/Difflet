// Updating a pull request from its target branch: what is offered, to whom, and the way remembered per repository.

export type UpdateMethod = 'merge' | 'rebase'

/** Where the pull request stands against its target branch, as its host says */
export interface Behind {
  /** The target's commits it doesn't have */
  behind: number
  /** Whether it conflicts with the target; null while the host works it out */
  conflicts: boolean | null
  headSha: string
  baseRef: string
  /** How its host can update it: GitHub both ways, GitLab by rebase only */
  methods: UpdateMethod[]
}

export interface MethodChoice {
  method: UpdateMethod
  /** Why it isn't offered here */
  off: string | null
}

export interface UpdateOffer {
  /** "3 commits behind main" */
  label: string
  conflicts: boolean
  /** The ways in the menu, merge first */
  choices: MethodChoice[]
  /** What the button does: the way remembered for the repository if it is offered, else merge */
  chosen: UpdateMethod | null
  /** What it does to someone else's branch */
  warning: string | null
  /** Why the button can't be used now */
  off: string | null
}

export const METHOD_LABEL: Record<UpdateMethod, string> = { merge: 'Update with merge', rebase: 'Update with rebase' }

/**
 * What the pull request pane offers, or nothing when the pull request isn't behind (or is closed, or the answer is
 * about another head). On someone else's pull request only a merge is offered: a rebase rewrites the author's branch.
 */
export function updateOffer(input: {
  behind: Behind
  headSha: string
  open: boolean
  author: string | null
  login: string | null
  remembered: UpdateMethod | null
  /** Why nothing may change the branch now (an agent at work, a fix waiting) */
  busy: string | null
}): UpdateOffer | null {
  const { behind, author } = input
  if (!input.open || behind.behind <= 0 || behind.headSha.toLowerCase() !== input.headSha.toLowerCase()) return null
  const mine = !!author && !!input.login && author.toLowerCase() === input.login.toLowerCase()
  const whose = author ? `${author}'s` : "the author's"
  const choices: MethodChoice[] = (['merge', 'rebase'] as const)
    .filter((m) => behind.methods.includes(m))
    .map((method) => ({ method, off: method === 'rebase' && !mine ? `A rebase rewrites ${whose} branch: only on your own pull requests` : null }))
  const offered = choices.filter((c) => !c.off).map((c) => c.method)
  const chosen = input.remembered && offered.includes(input.remembered) ? input.remembered : offered.includes('merge') ? 'merge' : (offered[0] ?? null)
  const conflicts = behind.conflicts === true
  const n = behind.behind
  return {
    label: `${n} commit${n === 1 ? '' : 's'} behind ${behind.baseRef}`,
    conflicts,
    choices,
    chosen,
    warning: !mine && chosen === 'merge' ? `Adds a merge commit to ${whose} branch` : null,
    off: conflicts
      ? `It conflicts with ${behind.baseRef}: resolve the conflicts first`
      : !chosen
        ? `Its host updates it by rebase only, which rewrites ${whose} branch: ask them, or do it on the host`
        : input.busy,
  }
}

const KEY = 'leafdiff-update-method'

function stored(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const repoKey = (connector: string, repo: string) => `${connector}:${repo.toLowerCase()}`

/** The way last used on the repository */
export function rememberedMethod(connector: string, repo: string): UpdateMethod | null {
  const value = stored()[repoKey(connector, repo)]
  return value === 'merge' || value === 'rebase' ? value : null
}

export function rememberMethod(connector: string, repo: string, method: UpdateMethod) {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify({ ...stored(), [repoKey(connector, repo)]: method }))
  } catch {
    // Not kept: merge stays the default
  }
}
