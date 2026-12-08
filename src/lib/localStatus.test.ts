import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LocalFacts, PrSummary } from './api.ts'
import { autoStatus, headOf, statusLanes, statusOf, statusSummary, type LocalStatus } from './localStatus.ts'

const HEAD = 'a'.repeat(40)
const none: LocalFacts = { drafts: 0, manual: null, publishedHead: null, active: null, review: null }
const facts = (over: Partial<LocalFacts>): LocalFacts => ({ ...none, ...over })

test('works the status out from what is known, first match wins', () => {
  const cases: [string, LocalFacts | undefined, string | null, string | null, LocalStatus][] = [
    ['nothing known', undefined, HEAD, null, 'waiting'],
    ['nothing started', none, HEAD, 'SUCCESS', 'waiting'],
    ['CI failing', none, HEAD, 'FAILURE', 'blocked'],
    ['an agent at work', facts({ active: 'running', drafts: 2 }), HEAD, 'FAILURE', 'running'],
    ['an agent asking you', facts({ active: 'waiting' }), HEAD, null, 'decision'],
    ['comments drafted', facts({ drafts: 2, review: { state: 'failed', findings: 0, dismissed: 0 } }), HEAD, null, 'publish'],
    ['the review failed', facts({ review: { state: 'failed', findings: 0, dismissed: 0 } }), HEAD, null, 'blocked'],
    ['the review was cut short', facts({ review: { state: 'interrupted', findings: 0, dismissed: 0 } }), HEAD, null, 'blocked'],
    ['findings to read', facts({ review: { state: 'passed', findings: 3, dismissed: 1 }, publishedHead: HEAD }), HEAD, null, 'decision'],
    ['every finding dismissed', facts({ review: { state: 'passed', findings: 2, dismissed: 2 } }), HEAD, null, 'waiting'],
    ['published at the head', facts({ publishedHead: HEAD }), HEAD.toUpperCase(), 'FAILURE', 'done'],
    ['published, head not known', facts({ publishedHead: HEAD }), null, null, 'done'],
    ['new commits since', facts({ publishedHead: HEAD }), 'b'.repeat(40), null, 'waiting'],
  ]
  for (const [what, known, head, ci, expected] of cases) assert.equal(autoStatus(known, head, ci), expected, what)
})

const pr = (number: number, over: Partial<PrSummary> = {}): PrSummary => ({
  connector: 'c1',
  repo: 'acme/shop',
  number,
  title: 't',
  author: 'ana',
  updatedAt: '',
  draft: false,
  state: 'open',
  url: '',
  comments: 0,
  createdAt: '',
  labels: [],
  checks: null,
  conflicts: false,
  ...over,
})

test('a status set by hand wins, and the automatic one is still known', () => {
  const known = { 'c1/acme/shop#1': facts({ manual: 'blocked', drafts: 1 }), 'c1/acme/shop#2': facts({ manual: 'bogus' }) }
  assert.deepEqual(statusOf(pr(1), known, {}), { status: 'blocked', auto: 'publish', manual: true })
  assert.deepEqual(statusOf(pr(2), known, {}), { status: 'waiting', auto: 'waiting', manual: false })
})

test('the head comes from the checks asked apart, else from the list', () => {
  assert.equal(headOf(pr(1, { headSha: 'x' }), { 'c1/acme/shop#1': { checks: null, review: null, mergeable: null, headSha: 'y' } }), 'y')
  assert.equal(headOf(pr(1, { headSha: 'x' }), {}), 'x')
  assert.equal(headOf(pr(1), {}), null)
})

test('lanes hold every status in order, and the summary says what waits on you', () => {
  const status = (p: PrSummary): LocalStatus => (p.number === 1 ? 'decision' : p.number === 2 ? 'publish' : 'decision')
  const lanes = statusLanes([pr(1), pr(2), pr(3)], status)
  assert.deepEqual(lanes.map((l) => l.id), ['waiting', 'running', 'decision', 'publish', 'done', 'blocked'])
  assert.deepEqual(lanes[2].items.map((p) => p.number), [1, 3])
  assert.equal(statusSummary([pr(1), pr(2), pr(3)], status), '2 need me · 1 to publish')
  assert.equal(statusSummary([], status), '')
})
