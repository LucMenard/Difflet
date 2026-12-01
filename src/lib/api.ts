// Every call to the Rust side goes through here. Outside Tauri (a plain browser, to look at the interface) the calls
// are answered by the fixtures, so the screens can be checked without GitHub or Sprocket.
import { invoke } from '@tauri-apps/api/core'

export const inTauri = '__TAURI_INTERNALS__' in window

export interface AppError {
  kind: string
  message: string
}

export function isAppError(e: unknown): e is AppError {
  return typeof e === 'object' && e !== null && 'message' in e && 'kind' in e
}

export function messageOf(e: unknown): string {
  if (isAppError(e)) return e.message
  if (e instanceof Error) return e.message
  return String(e)
}

export interface GitHubUser {
  login: string
  name: string | null
  avatarUrl: string | null
}

export type ListTab = 'review' | 'mine' | 'done'

export interface PrSummary {
  repo: string
  number: number
  title: string
  author: string | null
  updatedAt: string
  draft: boolean
  state: 'open' | 'closed' | 'merged'
  url: string
  comments: number
}

export interface Reviewer {
  name: string
  state: string
}

export interface ThreadComment {
  id: string
  databaseId: number | null
  author: string | null
  body: string
  createdAt: string
  url: string
}

export interface Thread {
  id: string
  path: string
  line: number | null
  startLine: number | null
  resolved: boolean
  outdated: boolean
  diffHunk: string | null
  comments: ThreadComment[]
}

export interface PrDetail {
  repo: string
  number: number
  title: string
  body: string
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  draft: boolean
  author: string | null
  headRef: string
  headSha: string
  baseRef: string
  crossRepository: boolean
  additions: number
  deletions: number
  changedFiles: number
  createdAt: string
  updatedAt: string
  reviewDecision: string | null
  reviewers: Reviewer[]
  checks: string | null
  threads: Thread[]
  warnings: string[]
}

export interface PrFile {
  path: string
  previousPath: string | null
  status: string
  additions: number
  deletions: number
  patch: string | null
}

export interface RepoFolder {
  repo: string
  folder: string
}

export interface SprocketSession {
  address: string
  reachable: boolean
  version: string | null
  agentsReady: boolean
  message: string | null
}

export interface Workflow {
  id: string
  name: string
  description: string | null
}

export type Severity = 'high' | 'medium' | 'low'

export interface Finding {
  id: number
  severity: Severity
  title: string
  file: string | null
  line: number | null
  endLine: number | null
  body: string
  suggestion: string | null
  foundBy: string[]
  jobIds: string[]
  headSha: string | null
  at: string
}

export interface Job {
  id: string
  stepId: string
  kind: string
  state: string
  output: string | null
  error: string | null
  costUsd: number | null
  superseded: boolean
  scope: string
}

export interface Approval {
  id: string
  kind: string
  summary: string
}

/** A Sprocket run, as its lists describe it */
export interface Run {
  id: string
  workflowName: string
  number: number
  state: string
  startedAt: string
  endedAt: string | null
  startedBy: string
  pullRequest: { headSha: string } | null
  jobs: Job[]
  approvals: Approval[]
  findingCount: number
  costUsd: number
}

export interface QuestionTurn {
  question: string
  answer: string | null
  at: string
}

export interface Question {
  id: string
  agentType: string
  /** `running`, `done`, `failed`, `stopped`, `interrupted` */
  state: string
  turns: QuestionTurn[]
  costUsd: number
  error: string | null
  fromJob: string | null
  createdAt: string
}

/** The pull request as Sprocket takes it */
export interface PrRef {
  repo: string
  number: number
  title: string
  headSha: string
  baseRef: string
}

export interface Ask {
  item: string
  agentType: string
  context: string
  question: string
  pullRequest: PrRef
  fromJob: string | null
  askedBy: string
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!inTauri) {
    const { answer } = await import('./fixtures')
    return answer(command, args ?? {}) as Promise<T>
  }
  return invoke<T>(command, args)
}

export const api = {
  githubSignIn: (token: string) => call<GitHubUser>('github_sign_in', { token }),
  githubSession: () => call<GitHubUser | null>('github_session'),
  githubSignOut: () => call<void>('github_sign_out'),
  prList: (tab: ListTab) => call<PrSummary[]>('pr_list', { tab }),
  prDetail: (repo: string, number: number) => call<PrDetail>('pr_detail', { repo, number }),
  prFiles: (repo: string, number: number) => call<PrFile[]>('pr_files', { repo, number }),

  reposList: () => call<RepoFolder[]>('repos_list'),
  repoLink: (repo: string, folder: string) => call<RepoFolder>('repo_link', { repo, folder }),
  repoUnlink: (repo: string) => call<void>('repo_unlink', { repo }),

  itemQuestions: (repo: string, number: number) => call<Record<string, string>>('item_questions', { repo, number }),
  dismissedFindings: (repo: string, number: number) =>
    call<Record<string, string | null>>('dismissed_findings', { repo, number }),
  dismissFinding: (repo: string, number: number, finding: string, reason: string | null, undo: boolean) =>
    call<void>('dismiss_finding', { repo, number, finding, reason, undo }),
  settings: () => call<Record<string, string>>('settings'),
  setSetting: (key: 'reviewWorkflow' | 'explainAgent', value: string | null) => call<void>('set_setting', { key, value }),

  sprocketSignIn: (address: string, token: string | null) => call<SprocketSession>('sprocket_sign_in', { address, token }),
  sprocketSession: () => call<SprocketSession | null>('sprocket_session'),
  sprocketSignOut: () => call<void>('sprocket_sign_out'),
  workflows: () => call<Workflow[]>('sprocket_workflows'),
  runs: (repo: string, number: number) => call<Run[]>('sprocket_runs', { repo, number }),
  findings: (runId: string) => call<Finding[]>('sprocket_findings', { runId }),
  startReview: (workflow: string, pullRequest: PrRef, startedBy: string, busy: boolean) =>
    call<Run>('sprocket_start_review', { review: { workflow, pullRequest, startedBy, busy } }),
  cancelRun: (runId: string, by: string) => call<void>('sprocket_cancel_run', { runId, by }),
  showRun: (runId: string) => call<void>('sprocket_show_run', { runId }),
  ask: (ask: Ask) => call<Question>('sprocket_ask', { ask }),
  question: (id: string) => call<Question>('sprocket_question', { id }),
  followUp: (id: string, question: string) => call<Question>('sprocket_follow_up', { id, question }),
  cancelQuestion: (id: string) => call<Question>('sprocket_cancel_question', { id }),
}
