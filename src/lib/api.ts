// Every call to the Rust side goes through here. Outside Tauri (a plain browser, to look at the interface) the calls
// are answered by the fixtures, so the screens can be checked without GitHub or Sprocket.
import { invoke } from '@tauri-apps/api/core'
import type { Person } from './reviewers'
import type { Behind, UpdateMethod } from './updateBranch'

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

export type ConnectorKind = 'github' | 'gitlab'

/** One account on one code host; its token stays on the Rust side */
export interface Connector {
  id: string
  kind: ConnectorKind
  name: string
  /** The host's web address: `https://github.com`, `https://gitlab.example.com` */
  web: string
  login: string
}

/** A pull request (a merge request on GitLab), wherever it lives */
export interface PrId {
  connector: string
  repo: string
  number: number
}

/** One connector's part of a list tab, or why it couldn't be read */
export interface ListPart {
  connector: string
  items: PrSummary[]
  /** How many the host says there are, when it says */
  total: number
  /** The host has more than `items`: the list was cut */
  cut: boolean
  /** What couldn't be read, the rest being there (a repository, a page) */
  warnings: string[]
  error: AppError | null
}

/** `all`: every open pull request of the repositories you follow */
export type ListTab = 'review' | 'mine' | 'all' | 'done'

/** A label (a tag) on a pull request; its colour is `#rrggbb` or none */
export interface Label {
  name: string
  color: string | null
}

export interface PrSummary {
  connector: string
  repo: string
  number: number
  title: string
  author: string | null
  updatedAt: string
  draft: boolean
  state: 'open' | 'closed' | 'merged'
  url: string
  comments: number
  createdAt: string
  labels: Label[]
  /** The checks, when the list itself says (GitLab's pipeline); GitHub's are asked apart */
  checks: string | null
  /** The list itself says it can't merge for conflicts (GitLab's); GitHub's conflicts are asked apart */
  conflicts: boolean
  /** Its head commit, when the list itself says */
  headSha?: string | null
}

/** What a host says of a listed pull request beyond the list */
export interface PrState {
  /** `SUCCESS`, `FAILURE`, `PENDING`, `ERROR`, `EXPECTED`; null without checks */
  checks: string | null
  /** `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`, `NONE` (no review yet, none required); null when not said */
  review: string | null
  /** `MERGEABLE`, `CONFLICTING`, `UNKNOWN` (the host is working it out); null when not said */
  mergeable: string | null
  /** Its head commit */
  headSha?: string | null
}

/** What LeafDiff knows of a pull request here, for its local status (`localStatus.ts`) */
export interface LocalFacts {
  /** Comments of your review not published */
  drafts: number
  /** The status you set by hand */
  manual: string | null
  /** The head commit at which you last published a review from LeafDiff */
  publishedHead: string | null
  /** A run LeafDiff started that is going: `running`, or `waiting` on you */
  active: string | null
  /** The latest review LeafDiff started since you last published */
  review: { state: string | null; findings: number; dismissed: number } | null
}

export interface PrStates {
  /** By `repo#number` */
  prs: Record<string, PrState>
  /** Whether the host gave reviews and conflicts too, or the checks only */
  reviews: boolean
}

export interface Reviewer {
  name: string
  state: string
}

export interface ThreadComment {
  id: string
  author: string | null
  body: string
  createdAt: string
  url: string
}

export interface Thread {
  id: string
  path: string
  line: number | null
  /** Which version `line` counts in: the base's for a thread on a removed line */
  side: Side
  /** The line it was left on, for a thread whose line is no longer in the diff */
  originalLine: number | null
  startLine: number | null
  resolved: boolean
  /** Whether you may resolve it (or unresolve it, when it is resolved) */
  canResolve: boolean
  outdated: boolean
  diffHunk: string | null
  comments: ThreadComment[]
}

/** One entry of a pull request's conversation, outside the threads on lines */
export interface Note {
  id: string
  /** A comment on the pull request as a whole, a review sent (its verdict and text), or something done */
  kind: 'comment' | 'review' | 'event'
  author: string | null
  /** Written by an app or a bot */
  bot: boolean
  /** What a comment or review says; for an event, what was done ("merged this") */
  body: string
  /** A review's verdict: APPROVED, CHANGES_REQUESTED, COMMENTED or DISMISSED */
  state: string | null
  createdAt: string
  url: string | null
}

export interface PrDetail {
  connector: string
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
  /** Comments on the pull request as a whole, reviews and events, oldest first */
  conversation: Note[]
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

/** A comment of your review, not sent yet: on a line of the pull request's version, or on none */
export interface Draft {
  id: number
  path: string | null
  line: number | null
  body: string
  /** The finding it was posted from */
  finding: string | null
  /** The same line in the base version, for an unchanged line */
  oldLine: number | null
  /** The file's base path, when it was renamed */
  oldPath: string | null
  /** Which version `line` counts in: the pull request's, or the base's for a removed line */
  side: Side
  /** The first line of a range that ends at `line`, and its side */
  startLine: number | null
  startSide: Side | null
}

/** A side of the diff: the pull request's version, or the base's (removed lines) */
export type Side = 'new' | 'old'

/** What went: on GitLab a send can stop halfway, and what went is not sent again */
export interface Sent {
  comments: number
  textSent: boolean
  verdictSent: boolean
  url: string | null
  failed: string | null
}

export type NewDraft = Pick<Draft, 'path' | 'line' | 'body' | 'finding'> &
  Partial<Pick<Draft, 'oldLine' | 'oldPath' | 'side' | 'startLine' | 'startSide'>>

export type Verdict = 'comment' | 'requestChanges' | 'approve'

export interface RepoFolder {
  connector: string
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
  /** It runs what it is asked: on a pull request, that is what Fix starts, and never a review */
  forRequests?: boolean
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

/** What an agent on a pull request waits for a decision on */
export interface PendingApproval {
  id: string
  /** `tool`: the agent asks to use a tool; `gate`: a step waits for a person */
  kind: string
  summary: string
  toolName: string | null
  input: Record<string, unknown> | null
  createdAt: string
  runId: string
  runNumber: number
  workflowName: string
  stepId: string | null
  /** Sprocket's name for the pull request: `acme/shop#412`, or `host/group/project#9` off github.com */
  prKey: string
  /** The decision taken and not yet applied: it can still be undone until `until` */
  held: { decision: 'approve' | 'reject'; by: string; until: string } | null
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
  /** What it was asked in words: set on a fix, never on a review */
  request: string | null
  pullRequest: { headSha: string } | null
  jobs: Job[]
  approvals: Approval[]
  findingCount: number
  costUsd: number
}

/** A fix on a pull request: an agent changing its checkout, or its change waiting to be pushed or discarded */
export interface Fix {
  /** Sprocket's run; none when it never started */
  runId: string | null
  /** The commit the checkout was at when it started */
  baseSha: string
  /** What it fixes: `finding:12`, `thread:<id>`; `change` for a change asked in your words */
  item: string
  title: string
  at: string
  /** LeafDiff pushes the change itself once the agent is done */
  pushWhenDone: boolean
  /** The pull request is yours: the push then goes on new commits of its branch */
  mine: boolean
  /** Why the change wasn't pushed by itself: it waits here */
  pushNote: string | null
  /** The commit the change was pushed as */
  pushedSha: string | null
}

export interface ChangedFile {
  path: string
  status: 'added' | 'modified' | 'deleted'
  /** None for a file that isn't text */
  additions: number | null
  deletions: number | null
}

/** What a fix changed in the checkout */
export interface FixChange {
  files: ChangedFile[]
  /** A unified diff, cut when very long */
  patch: string
  cut: boolean
  /** The agent made commits of its own: what is pushed is still one commit of yours */
  committed: boolean
  /** Stands for the whole change: pushing takes only the one shown */
  mark: string
  /** Why it can't be pushed from here: it can't be shown whole (content that isn't text, a submodule, too long) */
  blocked: string | null
  /** The checkout it is in */
  folder: string
}

export interface Pushed {
  sha: string
  branch: string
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
  connector: string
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
  connectors: () => call<Connector[]>('connectors_list'),
  connectorAdd: (connector: { kind: ConnectorKind; name: string | null; address: string | null; token: string }) =>
    call<Connector>('connector_add', { connector }),
  connectorSetToken: (id: string, token: string) => call<Connector>('connector_set_token', { id, token }),
  connectorRemove: (id: string) => call<void>('connector_remove', { id }),
  /** `repos`, for `all`: the repositories to list, per connector */
  prList: (tab: ListTab, repos?: Record<string, string[]>) => call<ListPart[]>('pr_list', { tab, repos: repos ?? null }),
  /** The checks (CI) of pull requests of one connector, by `repo#number`; none for one without checks */
  prChecks: (connector: string, prs: { repo: string; number: number }[]) => call<PrStates>('pr_checks', { connector, prs }),
  prDetail: (id: PrId) => call<PrDetail>('pr_detail', { ...id }),
  prFiles: (id: PrId) => call<PrFile[]>('pr_files', { ...id }),
  /** What LeafDiff knows of each pull request, by `connector/repo#number` */
  localStatuses: (prs: { connector: string; repo: string; number: number }[]) => call<Record<string, LocalFacts>>('local_statuses', { prs }),
  /** A status set by hand, or none to go back to automatic */
  setLocalStatus: (id: PrId, status: string | null) => call<void>('set_local_status', { ...id, status }),
  /** Asks Sprocket how the runs LeafDiff started are doing: whether anything changed */
  runsRefresh: () => call<boolean>('runs_refresh'),
  /** How far behind its target branch the pull request is */
  prBehind: (id: PrId) => call<Behind>('pr_behind', { ...id }),
  /** Brings the target's commits in, only while the head is `headSha`: the new head, or null while the host is at it */
  prUpdateBranch: (id: PrId, method: UpdateMethod, headSha: string) => call<{ headSha: string | null }>('pr_update_branch', { ...id, method, headSha }),
  /** Who can be asked for a review on the repository */
  repoPeople: (connector: string, repo: string) => call<Person[]>('repo_people', { connector, repo }),
  /** A person on the host, by username or name */
  peopleFind: (connector: string, query: string) => call<Person[]>('people_find', { connector, query }),
  /** Asks these people for a review, on the host at once: who it asks now, by login */
  requestReviewers: (id: PrId, logins: string[]) => call<string[]>('pr_request_reviewers', { ...id, logins }),

  drafts: (id: PrId) => call<Draft[]>('drafts_list', { ...id }),
  draftAdd: (id: PrId, draft: NewDraft) => call<Draft>('draft_add', { ...id, draft }),
  draftUpdate: (id: PrId, draftId: number, body: string) => call<void>('draft_update', { ...id, id: draftId, body }),
  draftRemove: (id: PrId, draftId: number) => call<void>('draft_remove', { ...id, id: draftId }),
  reviewSubmit: (id: PrId, review: { headSha: string; verdict: Verdict; body: string; outside: number[]; only: number[] }) =>
    call<Sent>('review_submit', { ...id, review }),
  /** After a send whose answer was lost: the review, if it got there anyway (its drafts are then gone); null if not */
  reviewCheckSent: (id: PrId, review: { headSha: string; verdict: Verdict; body: string; outside: number[]; only: number[] }) =>
    call<Sent | null>('review_check_sent', { ...id, review }),
  threadReply: (id: PrId, thread: string, body: string) => call<void>('thread_reply', { ...id, thread, body }),
  threadResolve: (id: PrId, thread: string, resolved: boolean) => call<void>('thread_resolve', { ...id, thread, resolved }),
  /** A comment on the pull request as a whole, posted at once: not part of your review */
  prComment: (id: PrId, body: string) => call<void>('pr_comment', { ...id, body }),

  reposList: () => call<RepoFolder[]>('repos_list'),
  repoLink: (connector: string, repo: string, folder: string) => call<RepoFolder>('repo_link', { connector, repo, folder }),
  repoUnlink: (connector: string, repo: string) => call<void>('repo_unlink', { connector, repo }),

  itemQuestions: (id: PrId) => call<Record<string, string>>('item_questions', { ...id }),
  itemQuestionForget: (id: PrId, item: string) => call<void>('item_question_forget', { ...id, item }),
  /** The files you marked as viewed, with the mark of the diff you viewed (kept in LeafDiff only) */
  viewedFiles: (id: PrId) => call<Record<string, string>>('viewed_files', { ...id }),
  setViewed: (id: PrId, path: string, mark: string | null) => call<void>('set_viewed', { ...id, path, mark }),
  dismissedFindings: (id: PrId) => call<Record<string, string | null>>('dismissed_findings', { ...id }),
  dismissFinding: (id: PrId, finding: string, reason: string | null, undo: boolean) =>
    call<void>('dismiss_finding', { ...id, finding, reason, undo }),
  settings: () => call<Record<string, string>>('settings'),
  setSetting: (key: 'reviewWorkflow' | 'explainAgent' | 'fixWorkflow', value: string | null) => call<void>('set_setting', { key, value }),

  sprocketSignIn: (address: string, token: string | null) => call<SprocketSession>('sprocket_sign_in', { address, token }),
  sprocketSession: () => call<SprocketSession | null>('sprocket_session'),
  sprocketSignOut: () => call<void>('sprocket_sign_out'),
  workflows: () => call<Workflow[]>('sprocket_workflows'),
  runs: (id: PrId) => call<Run[]>('sprocket_runs', { ...id }),
  findings: (runId: string) => call<Finding[]>('sprocket_findings', { runId }),
  startReview: (workflow: string, pullRequest: PrRef, startedBy: string, busy: boolean) =>
    call<Run>('sprocket_start_review', { review: { workflow, pullRequest, startedBy, busy } }),
  cancelRun: (runId: string, by: string) => call<void>('sprocket_cancel_run', { runId, by }),
  showRun: (runId: string) => call<void>('sprocket_show_run', { runId }),
  ask: (ask: Ask) => call<Question>('sprocket_ask', { ask }),
  question: (id: string) => call<Question>('sprocket_question', { id }),
  followUp: (id: string, question: string) => call<Question>('sprocket_follow_up', { id, question }),
  cancelQuestion: (id: string) => call<Question>('sprocket_cancel_question', { id }),
  approvals: () => call<PendingApproval[]>('sprocket_approvals'),
  /** Held `undoSeconds` before it reaches the agent, so `undoApproval` can take it back */
  decideApproval: (id: string, allow: boolean, by: string, undoSeconds: number) =>
    call<unknown>('sprocket_decide_approval', { id, allow, by, undoSeconds }),
  undoApproval: (id: string, by: string) => call<unknown>('sprocket_undo_approval', { id, by }),

  fix: (id: PrId) => call<Fix | null>('fix_get', { ...id }),
  /** Starts an agent on the checkout; `request` is what it is asked, `item` and `title` what is fixed */
  fixStart: (fix: {
    workflow: string
    pullRequest: PrRef
    startedBy: string
    item: string
    title: string
    request: string
    /** LeafDiff pushes the change once the agent is done */
    pushWhenDone?: boolean
    /** On someone else's pull request, said so */
    notMine?: boolean
    /** Another change on the one waiting */
    again?: boolean
  }) => call<Run>('fix_start', { fix }),
  fixChange: (id: PrId) => call<FixChange>('fix_change', { ...id }),
  /** The commit a change was pushed as, read from the checkout */
  fixPushedChange: (id: PrId, sha: string) => call<FixChange>('fix_pushed_change', { ...id, sha }),
  /** Commits the change shown (`mark`) and pushes it to the pull request's branch */
  fixPush: (id: PrId, message: string, mark: string) => call<Pushed>('fix_push', { ...id, message, mark }),
  fixDiscard: (id: PrId) => call<void>('fix_discard', { ...id }),
  /** Forgets a change pushed by itself */
  fixClose: (id: PrId) => call<void>('fix_close', { ...id }),
}
