import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Note, PrDetail, Run, Thread } from './api.ts'
import { badgeOf, convMeta, entries, initials, quoted, withQuote } from './conversation.ts'

const note = (id: string, at: string, over: Partial<Note> = {}): Note => ({ id, kind: 'comment', author: 'ana', bot: false, body: 'Hi', state: null, createdAt: at, url: null, ...over })
const thread = (id: string, at: string, resolved = false): Thread => ({
  id,
  path: 'a.rs',
  line: 3,
  side: 'new',
  originalLine: 3,
  startLine: null,
  resolved,
  canResolve: true,
  outdated: false,
  diffHunk: null,
  comments: [{ id: `${id}c`, author: 'bo', body: 'Why?', createdAt: at, url: '' }],
})
const pr = (over: Partial<PrDetail>): PrDetail =>
  ({ author: 'ana', reviewers: [{ name: 'bo', state: 'APPROVED' }], checks: null, threads: [], conversation: [], ...over }) as PrDetail

test('puts comments, threads and Sprocket reviews in time order, the checks last', () => {
  const run = { id: 'r1', workflowName: 'Review', state: 'passed', startedAt: '2026-01-01T02:00:00Z', endedAt: '2026-01-01T04:00:00Z', request: null, findingCount: 3 } as Run
  const fix = { ...run, id: 'r2', request: 'Pin it' } as Run
  const p = pr({
    conversation: [note('n1', '2026-01-01T01:00:00Z'), note('n2', '2026-01-01T05:00:00Z')],
    threads: [thread('t1', '2026-01-01T03:00:00Z')],
    checks: 'FAILURE',
  })
  const keys = entries(p, [run, fix], 'all').map((e) => e.key)
  assert.deepEqual(keys, ['note:n1', 'run:r1', 'thread:t1', 'run-end:r1', 'note:n2', 'checks'])
  const end = entries(p, [run], 'all').find((e) => e.key === 'run-end:r1')
  assert.equal(end?.kind === 'event' && end.text, 'finished its review with 3 findings')
})

test('shows the unresolved threads alone when asked', () => {
  const p = pr({ conversation: [note('n1', 't')], threads: [thread('t1', 't', true), thread('t2', 't')] })
  assert.deepEqual(entries(p, [], 'unresolved').map((e) => e.key), ['thread:t2'])
  assert.equal(convMeta(p), '1 comment · 2 threads on the code · 1 unresolved')
  assert.equal(convMeta(pr({})), '0 comments · 0 threads on the code')
})

test('badges people by how they stand on the pull request', () => {
  const p = pr({})
  assert.equal(badgeOf('ana', false, p), 'Author')
  assert.equal(badgeOf('bo', false, p), 'Reviewer')
  assert.equal(badgeOf('ci[bot]', true, p), 'Agent')
  assert.equal(badgeOf('zed', false, p), null)
})

test('quotes in Markdown, ahead of the answer', () => {
  assert.equal(quoted('bo', 'One\n\nTwo'), '> **bo** wrote:\n>\n> One\n>\n> Two')
  assert.equal(withQuote({ who: 'bo', text: 'Why?' }, ' Because. '), '> **bo** wrote:\n>\n> Why?\n\nBecause.')
  assert.equal(withQuote(null, ' ok '), 'ok')
  assert.equal(initials('deploy-preview[bot]'), 'DE')
  assert.equal(initials(null), '?')
})
