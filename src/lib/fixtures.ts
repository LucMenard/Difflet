// Answers for a plain browser (no Tauri): made-up pull requests, a finished review and a question being answered, so
// the screens can be looked at and checked without GitHub or Sprocket. Never loaded in the app.
import type { Connector, Draft, Finding, NewDraft, PrDetail, PrFile, PrSummary, Question, Run } from './api'

const connectors: Connector[] = [
  { id: 'c1', kind: 'github', name: 'GitHub', web: 'https://github.com', login: 'luc' },
  { id: 'c2', kind: 'gitlab', name: 'Work GitLab', web: 'https://gitlab.acme.net', login: 'lmenard' },
]

const SHA = '3f9c2a1b7d4e5f60718293a4b5c6d7e8f9012345'

type Bare = Omit<PrSummary, 'createdAt' | 'labels' | 'checks'>
const LABELS: Record<number, PrSummary['labels']> = {
  412: [
    { name: 'helm', color: '#0e8a16' },
    { name: 'needs-digest', color: '#d73a4a' },
  ],
  88: [{ name: 'terraform', color: '#5319e7' }],
  57: [
    { name: 'helm', color: '#428bca' },
    { name: 'memory', color: null },
  ],
}
const bareList: Bare[] = [
  {
    connector: 'c1',
    repo: 'acme/shop',
    number: 412,
    title: 'Pin the image digest in tenant values',
    author: 'ana',
    updatedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
    draft: false,
    state: 'open',
    url: 'https://github.com/acme/shop/pull/412',
    comments: 2,
  },
  {
    connector: 'c1',
    repo: 'acme/infra',
    number: 88,
    title: 'Move the AKS node pool to Standard_D8s_v5',
    author: 'bo',
    updatedAt: new Date(Date.now() - 5 * 3600_000).toISOString(),
    draft: true,
    state: 'open',
    url: 'https://github.com/acme/infra/pull/88',
    comments: 0,
  },
  {
    connector: 'c2',
    repo: 'platform/charts/inference',
    number: 57,
    title: 'Raise the inference pods\' memory limit',
    author: 'mina',
    updatedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
    draft: false,
    state: 'open',
    url: 'https://gitlab.acme.net/platform/charts/inference/-/merge_requests/57',
    comments: 1,
  },
]
const full = (pr: Bare, days: number): PrSummary => ({
  ...pr,
  createdAt: new Date(Date.parse(pr.updatedAt) - days * 86400_000).toISOString(),
  labels: LABELS[pr.number] ?? [],
  // GitHub's checks are asked apart; GitLab's list doesn't give its pipeline
  checks: null,
})
const list: PrSummary[] = bareList.map((pr, i) => full(pr, i + 1))
/** What "All" adds: pull requests of the same repositories that aren't yours to review */
const others: PrSummary[] = [
  ['Add a readiness probe to the shop chart', 'bo', 409, 3, false],
  ['Drop the legacy ingress', 'chen', 405, 9, false],
  ['WIP: split values per region', 'ana', 401, 30, true],
  ['Rotate the registry pull secret', 'dependabot', 398, 50, false],
].map(([title, author, number, hours, draft], i) =>
  full(
    {
      connector: 'c1',
      repo: 'acme/shop',
      number: number as number,
      title: title as string,
      author: author as string,
      updatedAt: new Date(Date.now() - (hours as number) * 3600_000).toISOString(),
      draft: draft as boolean,
      state: 'open',
      url: `https://github.com/acme/shop/pull/${number}`,
      comments: i,
    },
    i + 2,
  ),
)
const CHECK_STATES: Record<string, string> = { 'acme/shop#412': 'FAILURE', 'acme/shop#409': 'SUCCESS', 'acme/shop#405': 'PENDING', 'acme/shop#398': 'SUCCESS', 'acme/infra#88': 'SUCCESS' }

const detail: PrDetail = {
  connector: 'c1',
  repo: 'acme/shop',
  number: 412,
  title: 'Pin the image digest in tenant values',
  body: [
    'Bumps the image to **1.5.0** for every tenant.',
    '',
    '## Why',
    '',
    'The 1.4 line stops getting fixes next month. See [the release notes](https://github.com/acme/shop/releases).',
    '',
    '## To check',
    '',
    '- [x] `values-eu.yaml`',
    '- [ ] `values-us.yaml`',
  ].join('\n'),
  url: 'https://github.com/acme/shop/pull/412',
  state: 'OPEN',
  draft: false,
  author: 'ana',
  headRef: 'ana/pin-digest',
  headSha: SHA,
  baseRef: 'main',
  crossRepository: false,
  additions: 18,
  deletions: 16,
  changedFiles: 2,
  createdAt: new Date(Date.now() - 86400_000).toISOString(),
  updatedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
  reviewDecision: 'REVIEW_REQUIRED',
  reviewers: [
    { name: 'bo', state: 'APPROVED' },
    { name: 'luc', state: 'REQUESTED' },
  ],
  checks: 'FAILURE',
  threads: [
    {
      id: 'T_1',
      path: 'charts/shop/values-eu.yaml',
      line: 12,
      side: 'new',
      originalLine: 12,
      startLine: null,
      resolved: false,
      outdated: false,
      diffHunk: '@@ -10,4 +10,5 @@ image:',
      comments: [
        {
          id: 'C_1',
          author: 'bo',
          body: 'Shouldn\'t this be `Always` for a `latest`-style tag?',
          createdAt: new Date(Date.now() - 3600_000).toISOString(),
          url: 'https://github.com/acme/shop/pull/412#discussion_r1',
        },
        {
          id: 'C_2',
          author: 'ana',
          body: 'The tag is fixed, so `IfNotPresent` saves a pull on every restart.',
          createdAt: new Date(Date.now() - 1800_000).toISOString(),
          url: 'https://github.com/acme/shop/pull/412#discussion_r2',
        },
      ],
    },
    {
      id: 'T_2',
      path: 'charts/shop/values-eu.yaml',
      line: 10,
      side: 'new',
      originalLine: 10,
      startLine: null,
      resolved: true,
      outdated: false,
      diffHunk: null,
      comments: [
        { id: 'C_3', author: 'chen', body: 'Is this the right registry?', createdAt: new Date(Date.now() - 7200_000).toISOString(), url: 'https://github.com/acme/shop/pull/412#discussion_r3' },
        { id: 'C_4', author: 'ana', body: 'Yes, ghcr since the move.', createdAt: new Date(Date.now() - 7000_000).toISOString(), url: 'https://github.com/acme/shop/pull/412#discussion_r4' },
      ],
    },
    {
      id: 'T_3',
      path: 'charts/shop/values-us.yaml',
      line: null,
      side: 'new',
      originalLine: 7,
      startLine: null,
      resolved: false,
      outdated: true,
      diffHunk: null,
      comments: [{ id: 'C_5', author: 'bo', body: 'This block was duplicated from the EU file.', createdAt: new Date(Date.now() - 86400_000).toISOString(), url: 'https://github.com/acme/shop/pull/412#discussion_r5' }],
    },
  ],
  warnings: [],
}

const files: PrFile[] = [
  {
    path: 'charts/shop/values-eu.yaml',
    previousPath: null,
    status: 'modified',
    additions: 2,
    deletions: 1,
    patch: [
      '@@ -10,4 +10,5 @@ image:',
      '   repository: ghcr.io/acme/shop',
      '-  tag: 1.4.2',
      '+  tag: 1.5.0',
      '+  pullPolicy: IfNotPresent',
      '   resources: {}',
    ].join('\n'),
  },
  {
    path: 'charts/shop/values-us.yaml',
    previousPath: null,
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: ['@@ -10,3 +10,3 @@ image:', '   repository: ghcr.io/acme/shop', '-  tag: 1.4.2', '+  tag: 1.5.0'].join('\n'),
  },
]

const findings: Finding[] = [
  {
    id: 7,
    severity: 'high',
    title: 'The tag is not pinned to a digest',
    file: 'charts/shop/values-eu.yaml',
    line: 11,
    endLine: null,
    body: 'A tag can be pushed again with other content. Pin `1.5.0@sha256:…` so every tenant runs the same image.',
    suggestion: '  tag: 1.5.0@sha256:<digest>',
    foundBy: ['security-reviewer', 'code-reviewer'],
    jobIds: ['a1'],
    headSha: SHA,
    at: new Date().toISOString(),
  },
  {
    id: 9,
    severity: 'low',
    title: 'values-us.yaml has no pullPolicy',
    file: 'charts/shop/values-us.yaml',
    line: 11,
    endLine: null,
    body: 'The EU file sets `IfNotPresent` but the US one keeps the chart default.',
    suggestion: null,
    foundBy: ['code-reviewer'],
    jobIds: ['a2'],
    headSha: SHA,
    at: new Date().toISOString(),
  },
]

const run: Run = {
  id: 'r131',
  workflowName: 'Review a pull request',
  number: 131,
  state: 'passed',
  startedAt: new Date(Date.now() - 600_000).toISOString(),
  endedAt: new Date(Date.now() - 300_000).toISOString(),
  startedBy: 'Difflet: luc',
  pullRequest: { headSha: SHA },
  jobs: [
    { id: 'a1', stepId: 'code_review', kind: 'agent', state: 'done', output: null, error: null, costUsd: 0.31, superseded: false, scope: '' },
    { id: 'a2', stepId: 'security_review', kind: 'agent', state: 'done', output: null, error: null, costUsd: 0.27, superseded: false, scope: '' },
    {
      id: 'a3',
      stepId: 'summary',
      kind: 'agent',
      state: 'done',
      output: 'The image tag moves to 1.5.0 in two tenant files; templates are untouched. Safe to merge once the tag is pinned to a digest.',
      error: null,
      costUsd: 0.02,
      superseded: false,
      scope: '',
    },
  ],
  approvals: [],
  findingCount: 2,
  costUsd: 0.6,
}

const ANSWER = `**In short:** a tag like \`1.5.0\` can be pushed again with different content, so two tenants can run different images under the same name.

**Why it matters here**
- The chart is deployed to each tenant at a different time.
- \`IfNotPresent\` keeps whatever image a node already has.

**How to fix it:** pin the digest:

\`\`\`yaml
tag: 1.5.0@sha256:<digest>
\`\`\``

const questions = new Map<string, { q: Question; started: number }>()
const drafts: Draft[] = []
const viewed = new Map<string, string>()
let nextDraft = 1
const asked = new Map<string, string>()
const dismissed = new Map<string, string | null>()
const repos = [{ connector: 'c1', repo: 'acme/shop', folder: 'C:\\src\\shop' }]

function grow(entry: { q: Question; started: number }): Question {
  const last = entry.q.turns[entry.q.turns.length - 1]
  if (entry.q.state === 'running') {
    const shown = Math.min(ANSWER.length, Math.floor((Date.now() - entry.started) / 8))
    last.answer = ANSWER.slice(0, shown)
    if (shown >= ANSWER.length) entry.q.state = 'done'
  }
  return structuredClone(entry.q)
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** How many times each command was called, for the checks that drive this in a browser */
const calls: Record<string, number> = {}
;(globalThis as { __fixtureCalls?: Record<string, number> }).__fixtureCalls = calls
/** The reviews started here, by pull request: they are running */
const started = new Map<string, Run>()

export async function answer(command: string, args: Record<string, unknown>): Promise<unknown> {
  calls[command] = (calls[command] ?? 0) + 1
  await wait(150)
  switch (command) {
    case 'connectors_list':
      return connectors
    case 'connector_add':
      return connectors[0]
    case 'pr_list': {
      const repos = (args.repos ?? {}) as Record<string, string[]>
      const followed = (pr: PrSummary) => (repos[pr.connector] ?? []).includes(pr.repo)
      const items = args.tab === 'review' ? list : args.tab === 'mine' ? [] : args.tab === 'all' ? [...list, ...others].filter(followed) : list.slice(1)
      return connectors.map((c) => {
        const mine = items.filter((pr) => pr.connector === c.id)
        return { connector: c.id, items: mine, total: mine.length, cut: false, warnings: [], error: null }
      })
    }
    case 'pr_checks':
      return Object.fromEntries((args.prs as { repo: string; number: number }[]).map((p) => [`${p.repo}#${p.number}`, CHECK_STATES[`${p.repo}#${p.number}`]]).filter(([, state]) => state))
    case 'pr_detail': {
      // A copy: a reply added to it later must read as a change
      if (args.number === 412) return structuredClone(detail)
      const pr = list.find((p) => p.number === args.number && p.connector === args.connector) ?? list[1]
      return { ...detail, ...pr, state: 'OPEN', threads: [], checks: pr.connector === 'c2' ? 'PENDING' : null, reviewers: [], additions: 0, deletions: 0 }
    }
    case 'pr_files':
      // A long pull request, to see that "All files" stays light
      if (args.number === 88) {
        return Array.from({ length: 300 }, (_, i) => ({
          path: `clusters/tenant-${String(i).padStart(3, '0')}/values.yaml`,
          previousPath: null,
          status: 'modified',
          additions: 2,
          deletions: 1,
          patch: ['@@ -10,4 +10,5 @@ image:', '   repository: ghcr.io/acme/shop', '-  tag: 1.4.2', '+  tag: 1.5.0', `+  tenant: t${i}`, '   resources: {}'].join('\n'),
        }))
      }
      return files
    case 'repos_list':
      return repos
    case 'repo_link':
      return { connector: args.connector, repo: args.repo, folder: args.folder }
    case 'item_questions':
      return Object.fromEntries(asked)
    case 'item_question_forget':
      asked.delete(String(args.item))
      return null
    case 'viewed_files':
      return Object.fromEntries(viewed)
    case 'set_viewed':
      if (args.mark) viewed.set(String(args.path), String(args.mark))
      else viewed.delete(String(args.path))
      return null
    case 'dismissed_findings':
      return Object.fromEntries(dismissed)
    case 'dismiss_finding':
      if (args.undo) dismissed.delete(String(args.finding))
      else dismissed.set(String(args.finding), (args.reason as string | null) ?? null)
      return null
    case 'drafts_list':
      return structuredClone(drafts)
    case 'draft_add': {
      const d: Draft = { id: nextDraft++, oldLine: null, oldPath: null, side: 'new', startLine: null, startSide: null, ...(args.draft as NewDraft) }
      drafts.push(d)
      return d
    }
    case 'draft_update': {
      const d = drafts.find((x) => x.id === args.id)
      if (d) d.body = String(args.body)
      return null
    }
    case 'draft_remove': {
      const at = drafts.findIndex((x) => x.id === args.id)
      if (at >= 0) drafts.splice(at, 1)
      return null
    }
    case 'review_submit': {
      const only = (args.review as { only: number[] }).only
      const n = drafts.filter((d) => only.includes(d.id)).length
      for (const id of only) {
        const at = drafts.findIndex((d) => d.id === id)
        if (at >= 0) drafts.splice(at, 1)
      }
      return { comments: n, textSent: true, verdictSent: true, url: 'https://github.com/acme/shop/pull/412#pullrequestreview-1', failed: null }
    }
    case 'thread_reply': {
      const thread = detail.threads.find((t) => t.id === args.thread)
      if (!thread) throw { kind: 'forge', message: 'No such thread' }
      thread.comments.push({ id: `C_r${thread.comments.length}`, author: 'luc', body: String(args.body), createdAt: new Date().toISOString(), url: thread.comments[0]?.url ?? '' })
      return null
    }
    case 'settings':
      return { reviewWorkflow: 'review-a-pull-request' }
    case 'sprocket_session':
      // `?sprocket=off` shows the app as it is without Sprocket
      if (new URLSearchParams(globalThis.location?.search ?? '').get('sprocket') === 'off') return null
      return { address: 'http://127.0.0.1:47821', reachable: true, version: '0.9.0', agentsReady: true, message: null }
    case 'sprocket_sign_in':
      return { address: 'http://127.0.0.1:47821', reachable: true, version: '0.9.0', agentsReady: true, message: null }
    case 'sprocket_workflows':
      return [{ id: 'review-a-pull-request', name: 'Review a pull request', description: 'Reviews for bugs and security holes.' }]
    case 'sprocket_runs': {
      const now = started.get(`${args.repo}#${args.number}`)
      return [...(now ? [now] : []), ...(args.number === 412 ? [run] : [])]
    }
    case 'sprocket_findings':
      return findings
    case 'sprocket_start_review': {
      const review = args.review as { pullRequest: { repo: string; number: number } }
      const now: Run = { ...run, id: `r${132 + started.size}`, number: 132 + started.size, state: 'running', endedAt: null, findingCount: 0 }
      started.set(`${review.pullRequest.repo}#${review.pullRequest.number}`, now)
      return now
    }
    case 'sprocket_ask': {
      const ask = args.ask as { item: string; agentType: string; question: string; fromJob: string | null }
      const id = `q${questions.size + 1}`
      const q: Question = {
        id,
        agentType: ask.agentType,
        state: 'running',
        turns: [{ question: ask.question, answer: '', at: new Date().toISOString() }],
        costUsd: 0.04,
        error: null,
        fromJob: ask.fromJob,
        createdAt: new Date().toISOString(),
      }
      questions.set(id, { q, started: Date.now() })
      asked.set(ask.item, id)
      return grow(questions.get(id)!)
    }
    case 'sprocket_question': {
      const entry = questions.get(String(args.id))
      if (!entry) throw { kind: 'sprocket', message: 'No such question' }
      return grow(entry)
    }
    case 'sprocket_follow_up': {
      const entry = questions.get(String(args.id))!
      entry.q.turns.push({ question: String(args.question), answer: '', at: new Date().toISOString() })
      entry.q.state = 'running'
      entry.started = Date.now()
      return grow(entry)
    }
    case 'sprocket_cancel_question': {
      const entry = questions.get(String(args.id))!
      entry.q.state = 'stopped'
      return structuredClone(entry.q)
    }
    default:
      return null
  }
}
