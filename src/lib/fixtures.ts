// Answers for a plain browser (no Tauri): made-up pull requests, a finished review and a question being answered, so
// the screens can be looked at and checked without GitHub or Sprocket. Never loaded in the app.
import type { Connector, Draft, Finding, Fix, FixChange, NewDraft, PendingApproval, PrDetail, PrFile, PrState, PrSummary, Question, Run } from './api'

const connectors: Connector[] = [
  { id: 'c1', kind: 'github', name: 'GitHub', web: 'https://github.com', login: 'luc' },
  { id: 'c2', kind: 'gitlab', name: 'Work GitLab', web: 'https://gitlab.acme.net', login: 'lmenard' },
]

const SHA = '3f9c2a1b7d4e5f60718293a4b5c6d7e8f9012345'

type Bare = Omit<PrSummary, 'createdAt' | 'labels' | 'checks' | 'conflicts'>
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
  conflicts: false,
})
const list: PrSummary[] = bareList.map((pr, i) => full(pr, i + 1))
/** What "All" adds: pull requests of the same repositories that aren't yours to review */
const others: PrSummary[] = [
  ['Add a readiness probe to the shop chart', 'bo', 409, 3, false],
  ['Drop the legacy ingress', 'chen', 405, 9, false],
  ['WIP: split values per region', 'ana', 401, 30, true],
  ['Rename the value keys of the chart', 'chen', 395, 40, false],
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
let lateAsked = false
/** The local statuses set by hand, by `connector/repo#number` */
const manualStatus: Record<string, string | null> = {}
/** The head of #412 once its branch was updated from main */
let updatedHead: string | null = null
/** Who was asked for a review of #412 here */
const askedNow: string[] = []
/** Everyone on the hosts, as a search finds them; the first ones are on acme/shop */
const PEOPLE = [
  { login: 'ana', name: 'Ana Ruiz' },
  { login: 'bo', name: 'Bo Lind' },
  { login: 'luc', name: null },
  { login: 'nadia', name: 'Nadia Haddad' },
  { login: 'tom', name: 'Tom Okafor' },
  { login: 'kim', name: 'Kim Park' },
  { login: 'zed', name: null },
  { login: 'outsider', name: 'Olga Stein' },
]
/** What GitHub says of each when asked: one of each standing in acme/shop */
const STATES: Record<string, PrState> = {
  'acme/shop#412': { checks: 'FAILURE', review: 'REVIEW_REQUIRED', mergeable: 'MERGEABLE' },
  'acme/shop#409': { checks: 'SUCCESS', review: 'APPROVED', mergeable: 'MERGEABLE' },
  'acme/shop#405': { checks: 'PENDING', review: 'APPROVED', mergeable: 'MERGEABLE' },
  'acme/shop#401': { checks: null, review: 'NONE', mergeable: 'MERGEABLE' },
  'acme/shop#395': { checks: null, review: 'CHANGES_REQUESTED', mergeable: 'MERGEABLE' },
  'acme/shop#398': { checks: 'SUCCESS', review: 'NONE', mergeable: 'CONFLICTING' },
  'acme/infra#88': { checks: 'SUCCESS', review: 'REVIEW_REQUIRED', mergeable: 'MERGEABLE' },
}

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
      canResolve: true,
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
      canResolve: true,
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
      canResolve: true,
      outdated: true,
      diffHunk: null,
      comments: [{ id: 'C_5', author: 'bo', body: 'This block was duplicated from the EU file.', createdAt: new Date(Date.now() - 86400_000).toISOString(), url: 'https://github.com/acme/shop/pull/412#discussion_r5' }],
    },
  ],
  conversation: [
    { id: 'K_1', kind: 'event', author: 'ana', bot: false, body: 'added 2 commits', state: null, createdAt: new Date(Date.now() - 86400_000).toISOString(), url: null },
    {
      id: 'I_1',
      kind: 'comment',
      author: 'ana',
      bot: false,
      body: 'Pins the image by digest in both regions, so a re-tagged `1.4.2` can no longer change what runs.',
      state: null,
      createdAt: new Date(Date.now() - 86000_000).toISOString(),
      url: 'https://github.com/acme/shop/pull/412#issuecomment-1',
    },
    { id: 'E_1', kind: 'event', author: 'ana', bot: false, body: 'asked luc for a review', state: null, createdAt: new Date(Date.now() - 85000_000).toISOString(), url: null },
    {
      id: 'I_2',
      kind: 'comment',
      author: 'deploy-preview[bot]',
      bot: true,
      body: 'Preview deployed to `shop-pr-412.preview.acme.dev`.',
      state: null,
      createdAt: new Date(Date.now() - 80000_000).toISOString(),
      url: 'https://github.com/acme/shop/pull/412#issuecomment-2',
    },
    {
      id: 'R_1',
      kind: 'review',
      author: 'bo',
      bot: false,
      body: 'Looks right to me. The US file can follow in another pull request.',
      state: 'APPROVED',
      createdAt: new Date(Date.now() - 5400_000).toISOString(),
      url: 'https://github.com/acme/shop/pull/412#pullrequestreview-9',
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

const changed = (path: string, lines: string[]): PrFile => ({
  path,
  previousPath: null,
  status: 'modified',
  additions: lines.filter((l) => l.startsWith('+')).length,
  deletions: lines.filter((l) => l.startsWith('-')).length,
  patch: lines.join('\n'),
})

const languageFiles: PrFile[] = [
  changed('infra/aks/main.tofu', [
    '@@ -12,6 +12,7 @@ resource "azurerm_kubernetes_cluster" "main" {',
    '   default_node_pool {',
    '     name       = "system"',
    '-    vm_size    = "Standard_D4s_v5"',
    '+    vm_size    = var.node_size # bigger for inference',
    '+    node_count = 3',
    '   }',
    '   tags = local.tags',
  ]),
  changed('charts/inference/templates/deployment.tpl', [
    '@@ -20,4 +20,4 @@ spec:',
    '       containers:',
    '         - name: server',
    '-          image: "{{ .Values.image.repository }}:1.4.2"',
    '+          image: "{{ .Values.image.repository }}:{{ .Chart.AppVersion }}"',
  ]),
  changed('scripts/Deploy.ps1', [
    '@@ -1,5 +1,6 @@',
    ' param([string]$Cluster = "aks-eu")',
    ' foreach ($ns in @("shop", "inference")) {',
    '-    Write-Host "Deploying $ns"',
    '+    Write-Host "Deploying $ns to $Cluster" # one at a time',
    '+    kubectl rollout status "deploy/$ns" --timeout 300s',
    ' }',
  ]),
  changed('src/Limits.cs', [
    '@@ -3,5 +3,5 @@ namespace Acme.Inference;',
    ' public static class Limits',
    ' {',
    '-    public const int MemoryMb = 8192;',
    '+    public const int MemoryMb = 16384; // vLLM needs room for the KV cache',
    '     public static string Describe() => $"{MemoryMb} MB";',
  ]),
  changed('docs/inference.md', [
    '@@ -1,6 +1,8 @@',
    ' # Inference pods',
    ' ',
    '-Each pod gets **8 GB** of memory.',
    '+Each pod gets **16 GB** of memory, for the `vLLM` KV cache.',
    '+See [the sizing notes](https://example.com/sizing).',
    ' ',
    ' - One pod per tenant',
  ]),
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
  request: null,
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

const param = (name: string) => new URLSearchParams(globalThis.location?.search ?? '').get(name)

let publishFailedOnce = false

/** The drafts sent with a review go, as on the host */
function sendDrafts(only: number[]) {
  const n = drafts.filter((d) => only.includes(d.id)).length
  for (const id of only) {
    const at = drafts.findIndex((d) => d.id === id)
    if (at >= 0) drafts.splice(at, 1)
  }
  return { comments: n, textSent: true, verdictSent: true, url: 'https://github.com/acme/shop/pull/412#pullrequestreview-1', failed: null }
}

/** What agents wait on you for: `?requests=none` shows the app with nobody asking */
const requests = new Map<string, PendingApproval>(
  param('requests') === 'none'
    ? []
    : [
        [
          'ap1',
          {
            id: 'ap1',
            kind: 'tool',
            summary: 'Bash',
            toolName: 'Bash',
            input: { command: 'make integration-test CLUSTER=snqd SUITE=keda-cooldown' },
            createdAt: new Date(Date.now() - 90_000).toISOString(),
            runId: 'r132',
            runNumber: 132,
            workflowName: 'Review a pull request',
            stepId: 'code_review',
            prKey: 'acme/shop#412',
            held: null,
          },
        ],
      ],
)

/** The fix on a pull request, with when it started: its run works, then waits for an approval, then is done */
const fixes = new Map<string, { fix: Fix; started: number; number: number; stopped: boolean }>()
const NEW_SHA = '9a41c9e2b7d4e5f60718293a4b5c6d7e8f901234'
const FIX_CHANGE: FixChange = {
  files: [
    { path: 'charts/shop/values-eu.yaml', status: 'modified', additions: 1, deletions: 1 },
    { path: 'charts/shop/DIGESTS.md', status: 'added', additions: 2, deletions: 0 },
  ],
  patch: [
    'diff --git a/charts/shop/values-eu.yaml b/charts/shop/values-eu.yaml',
    'index 3f9c2a1..9a41c9e 100644',
    '--- a/charts/shop/values-eu.yaml',
    '+++ b/charts/shop/values-eu.yaml',
    '@@ -10,3 +10,3 @@ image:',
    '   repository: ghcr.io/acme/shop',
    '-  tag: 1.5.0',
    '+  tag: 1.5.0@sha256:3f2a9c',
    '   pullPolicy: IfNotPresent',
    'diff --git a/charts/shop/DIGESTS.md b/charts/shop/DIGESTS.md',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/charts/shop/DIGESTS.md',
    '@@ -0,0 +1,2 @@',
    '+# Digests',
    '+1.5.0 is sha256:3f2a9c',
  ].join('\n'),
  cut: false,
  committed: false,
  mark: 'm1',
  blocked: null,
  folder: 'C:\\src\\shop\\.claude\\worktrees\\pr-412',
}

function fixRun(entry: { fix: Fix; started: number; number: number; stopped: boolean }): Run {
  const age = Date.now() - entry.started
  // Long enough in each state to be seen between two polls of the runs
  const state = entry.stopped ? 'cancelled' : age < 1500 ? 'running' : age < 6500 ? 'waiting' : 'passed'
  const done = state === 'passed'
  return {
    id: entry.fix.runId!,
    workflowName: 'Fix on a pull request',
    number: entry.number,
    state,
    startedAt: new Date(entry.started).toISOString(),
    endedAt: done || entry.stopped ? new Date().toISOString() : null,
    startedBy: 'Difflet: luc',
    request: 'Fix this review finding.',
    pullRequest: { headSha: SHA },
    jobs: [
      {
        id: `${entry.fix.runId}-j`,
        stepId: 'fix',
        kind: 'agent',
        state: done ? 'done' : entry.stopped ? 'stopped' : state,
        output: done ? 'Pinned the tag to its digest in `values-eu.yaml`, and noted the digest in `DIGESTS.md`.' : null,
        error: null,
        costUsd: 0.12,
        superseded: false,
        scope: '',
      },
    ],
    approvals: state === 'waiting' ? [{ id: 'ap1', kind: 'tool', summary: 'Edit charts/shop/values-eu.yaml' }] : [],
    findingCount: 0,
    costUsd: 0.12,
  }
}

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
    case 'pr_checks': {
      // `?states=off`: a server that gives the checks only. `?mergeable=late`: one still working out, the first time
      // it is asked, whether a pull request merges cleanly
      const plain = param('states') === 'off'
      const late = param('mergeable') === 'late'
      const prs = (args.prs as { repo: string; number: number }[])
        .map((p) => `${p.repo}#${p.number}`)
        .filter((key) => STATES[key])
        .map((key) => {
          const state = STATES[key]
          if (plain) return [key, { checks: state.checks, review: null, mergeable: null }]
          if (late && key === 'acme/shop#409' && !lateAsked) {
            lateAsked = true
            return [key, { ...state, mergeable: 'UNKNOWN' }]
          }
          return [key, { ...state, headSha: key === 'acme/shop#401' ? SHA : null }]
        })
      return { prs: Object.fromEntries(prs), reviews: !plain }
    }
    case 'pr_detail': {
      // A copy: a reply added to it later must read as a change
      // `?fork=1`: as if it came from a fork
      // `?mine=1`: your own pull request. Once its branch is updated, it is at a new head
      if (args.number === 412)
        return {
          ...structuredClone(detail),
          crossRepository: param('fork') === '1',
          author: param('mine') === '1' ? 'luc' : detail.author,
          headSha: updatedHead ?? detail.headSha,
          reviewers: [...detail.reviewers.filter((r) => !askedNow.includes(r.name)), ...askedNow.map((name) => ({ name, state: 'REQUESTED' }))],
        }
      const pr = list.find((p) => p.number === args.number && p.connector === args.connector) ?? list[1]
      return { ...detail, ...pr, state: 'OPEN', threads: [], conversation: [], checks: pr.connector === 'c2' ? 'PENDING' : null, reviewers: [], additions: 0, deletions: 0 }
    }
    case 'local_statuses': {
      // One of each: #412 has findings to read (or comments drafted), #88 a review running, !57 a review published,
      // #409 a review that failed, #401 a review published before new commits. `?statuses=off`: LeafDiff knows nothing
      if (param('statuses') === 'off') return {}
      const none = { drafts: 0, manual: null, publishedHead: null, active: null, review: null }
      const known: Record<number, object> = {
        412: drafts.length > 0 ? { drafts: drafts.length } : { review: { state: 'passed', findings: 3, dismissed: 0 } },
        88: { active: 'running' },
        57: { publishedHead: SHA },
        409: { review: { state: 'failed', findings: 0, dismissed: 0 } },
        401: { publishedHead: 'e'.repeat(40) },
      }
      const prs = args.prs as { connector: string; repo: string; number: number }[]
      return Object.fromEntries(
        prs.map((p) => {
          const key = `${p.connector}/${p.repo}#${p.number}`
          return [key, { ...none, ...known[p.number], manual: manualStatus[key] ?? null }]
        }),
      )
    }
    case 'set_local_status':
      manualStatus[`${args.connector}/${args.repo}#${args.number}`] = (args.status as string | null) ?? null
      return null
    case 'runs_refresh': {
      // A change to push by itself whose agent is done: pushed, or kept with why it wasn't.
      // `?autopush=conflict`: the branch's new commits conflict with it
      let changed = false
      for (const entry of fixes.values()) {
        const f = entry.fix
        if (!f.pushWhenDone || f.pushNote || f.pushedSha || fixRun(entry).state !== 'passed') continue
        await wait(900)
        if (param('autopush') === 'conflict')
          f.pushNote = 'The branch got new commits that conflict with this change: nothing was pushed. It stays here: discard it and ask again on the new commits.'
        else {
          f.pushedSha = NEW_SHA
          detail.headSha = NEW_SHA
        }
        changed = true
      }
      return changed
    }
    case 'pr_behind': {
      // `?behind=conflict`: it conflicts with main; `?behind=0`: up to date. GitLab's merge requests rebase only
      if (args.number !== 412) return { behind: 0, conflicts: false, headSha: SHA, baseRef: 'main', methods: ['merge', 'rebase'] }
      const gitlab = args.connector === 'c2'
      return {
        behind: updatedHead || param('behind') === '0' ? 0 : 3,
        conflicts: param('behind') === 'conflict',
        headSha: updatedHead ?? SHA,
        baseRef: 'main',
        methods: gitlab ? ['rebase'] : ['merge', 'rebase'],
      }
    }
    case 'pr_update_branch': {
      // `?update=fail`: the host refuses it; `?update=slow`: still at it when LeafDiff stops waiting
      await wait(1500)
      if (param('update') === 'fail') throw { kind: 'forge', message: 'GitHub: merge conflict between base and head' }
      if (param('update') === 'slow') return { headSha: null }
      updatedHead = 'f'.repeat(40)
      return { headSha: updatedHead }
    }
    case 'repo_people':
      // `?people=fail`: the host won't say who is on the repository
      await wait(400)
      if (param('people') === 'fail') throw { kind: 'forge', message: 'GitHub: Resource not accessible by personal access token' }
      return PEOPLE.slice(0, 7)
    case 'people_find': {
      const q = String(args.query).trim().replace(/^@/, '').toLowerCase()
      return PEOPLE.filter((p) => p.login.includes(q) || p.name?.toLowerCase().includes(q)).slice(0, 8)
    }
    case 'pr_request_reviewers': {
      // `?request=fail`: the host refuses the whole request; `?request=one`: it keeps one reviewer, as GitLab Free does
      await wait(700)
      if (param('request') === 'fail') throw { kind: 'forge', message: 'GitHub: Reviews may only be requested from collaborators: outsider' }
      const logins = (args.logins as string[]).filter((l) => l !== 'ana')
      for (const l of param('request') === 'one' ? logins.slice(0, 1) : logins) if (!askedNow.includes(l)) askedNow.push(l)
      return [...askedNow, 'luc']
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
      // One file per language the diff colours, and Markdown to render
      if (args.number === 57) return [...files, ...languageFiles]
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
      // As long as GitHub takes, so the dialog's publishing state shows
      await new Promise((r) => setTimeout(r, 1200))
      // `?publish=lost`: GitHub doesn't answer, and the review isn't there; `?publish=lost-sent`: it is there anyway.
      // Once: sending again works
      const lost = param('publish')
      if ((lost === 'lost' || lost === 'lost-sent') && !publishFailedOnce) {
        publishFailedOnce = true
        throw { kind: 'network', message: 'GitHub did not answer. The review may have been sent anyway: look at the pull request before sending again.' }
      }
      return sendDrafts((args.review as { only: number[] }).only)
    }
    case 'review_check_sent': {
      await new Promise((r) => setTimeout(r, 800))
      return param('publish') === 'lost-sent' ? sendDrafts((args.review as { only: number[] }).only) : null
    }
    case 'thread_reply': {
      const thread = detail.threads.find((t) => t.id === args.thread)
      if (!thread) throw { kind: 'forge', message: 'No such thread' }
      thread.comments.push({ id: `C_r${thread.comments.length}`, author: 'luc', body: String(args.body), createdAt: new Date().toISOString(), url: thread.comments[0]?.url ?? '' })
      return null
    }
    case 'thread_resolve': {
      const thread = detail.threads.find((t) => t.id === args.thread)
      if (!thread) throw { kind: 'forge', message: 'No such thread' }
      thread.resolved = !!args.resolved
      return null
    }
    case 'pr_comment':
      detail.conversation.push({
        id: `I_n${detail.conversation.length}`,
        kind: 'comment',
        author: 'luc',
        bot: false,
        body: String(args.body),
        state: null,
        createdAt: new Date().toISOString(),
        url: 'https://github.com/acme/shop/pull/412#issuecomment-new',
      })
      return null
    case 'settings':
      return { reviewWorkflow: 'review-a-pull-request' }
    case 'sprocket_session':
      // `?sprocket=off` shows the app as it is without Sprocket
      if (param('sprocket') === 'off') return null
      return { address: 'http://127.0.0.1:47821', reachable: true, version: '0.9.0', agentsReady: true, message: null }
    case 'sprocket_sign_in':
      return { address: 'http://127.0.0.1:47821', reachable: true, version: '0.9.0', agentsReady: true, message: null }
    case 'sprocket_workflows':
      // `?fix=off`: a Sprocket with no workflow for Fix
      return [
        { id: 'review-a-pull-request', name: 'Review a pull request', description: 'Reviews for bugs and security holes.', forRequests: false },
        ...(param('fix') === 'off' ? [] : [{ id: 'fix-a-pull-request', name: 'Fix on a pull request', description: 'Fixes what you ask in the checkout.', forRequests: true }]),
      ]
    case 'sprocket_runs': {
      const now = started.get(`${args.repo}#${args.number}`)
      const fixing = fixes.get(`${args.repo}#${args.number}`)
      return [...(fixing ? [fixRun(fixing)] : []), ...(now ? [now] : []), ...(args.number === 412 ? [run] : [])]
    }
    case 'sprocket_cancel_run': {
      for (const entry of fixes.values()) if (entry.fix.runId === args.runId) entry.stopped = true
      return null
    }
    case 'fix_get':
      return fixes.get(`${args.repo}#${args.number}`)?.fix ?? null
    case 'fix_start': {
      // `?start=fail`: Sprocket refuses the start
      const asked = args.fix as { pullRequest: { repo: string; number: number }; item: string; title: string; pushWhenDone?: boolean; notMine?: boolean; again?: boolean }
      const key = `${asked.pullRequest.repo}#${asked.pullRequest.number}`
      const waiting = fixes.get(key)
      if (waiting?.fix.pushedSha && !asked.again) fixes.delete(key)
      else if (waiting && !asked.again) throw { kind: 'fixPending', message: 'A fix is already going or waiting on this pull request: push or discard it first' }
      if (!waiting && asked.again) throw { kind: 'notFound', message: 'No change waits on this pull request any more' }
      const mine = asked.pullRequest.number === 412 && param('mine') === '1'
      if (asked.pushWhenDone && !mine && !asked.notMine)
        throw { kind: 'notMine', message: "This pull request isn't yours: ask for the change on this computer, or say that it goes on someone else's branch" }
      await wait(500)
      if (param('start') === 'fail') throw { kind: 'sprocket', message: 'Sprocket: the workflow "fix-a-pull-request" is not offered on pull requests' }
      const n = 140 + fixes.size + (waiting ? 1 : 0)
      const entry = {
        fix: {
          runId: `f${n}`,
          baseSha: SHA,
          item: asked.item,
          title: asked.title,
          at: new Date().toISOString(),
          pushWhenDone: !!asked.pushWhenDone,
          mine,
          pushNote: null,
          pushedSha: null,
        },
        started: Date.now(),
        number: n,
        stopped: false,
      }
      fixes.set(key, entry)
      return fixRun(entry)
    }
    case 'fix_change':
      // `?fix=empty`: an agent that changed nothing; `?fix=binary`: one whose change can't be shown whole
      if (param('fix') === 'empty') return { files: [], patch: '', cut: false, committed: false, mark: 'm0', blocked: null, folder: FIX_CHANGE.folder }
      if (param('fix') === 'binary') return { ...FIX_CHANGE, blocked: "It has content that isn't text, which can't be shown here." }
      return FIX_CHANGE
    case 'fix_pushed_change':
      return { ...FIX_CHANGE, mark: `pushed:${args.sha}` }
    case 'fix_push': {
      if (args.mark !== FIX_CHANGE.mark) throw { kind: 'changed', message: 'The change is no longer the one shown: read it again before pushing' }
      fixes.delete(`${args.repo}#${args.number}`)
      // The pull request has the new commit
      detail.headSha = NEW_SHA
      return { sha: NEW_SHA, branch: detail.headRef }
    }
    case 'fix_discard':
    case 'fix_close':
      fixes.delete(`${args.repo}#${args.number}`)
      return null
    case 'sprocket_findings':
      return findings
    case 'sprocket_start_review': {
      const review = args.review as { pullRequest: { repo: string; number: number } }
      if (fixes.has(`${review.pullRequest.repo}#${review.pullRequest.number}`)) throw { kind: 'fixPending', message: 'A fix is going or waiting on this pull request: push or discard it first' }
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
    case 'sprocket_approvals': {
      const now = Date.now()
      // A held decision is applied once its time is up
      for (const [id, a] of requests) if (a.held && Date.parse(a.held.until) <= now) requests.delete(id)
      return structuredClone([...requests.values()])
    }
    case 'sprocket_decide_approval': {
      const a = requests.get(String(args.id))
      if (!a || a.held) throw { kind: 'sprocket', message: 'It was already decided' }
      a.held = { decision: args.allow ? 'approve' : 'reject', by: `Difflet: ${args.by}`, until: new Date(Date.now() + Number(args.undoSeconds) * 1000).toISOString() }
      return null
    }
    case 'sprocket_undo_approval': {
      const a = requests.get(String(args.id))
      if (!a?.held) throw { kind: 'sprocket', message: 'Nothing is held: it was already applied' }
      a.held = null
      return null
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
