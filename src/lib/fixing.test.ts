import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Finding, Thread } from './api.ts'
import { commitMessageFor, findingRequest, MAX_REQUEST, patchKinds, threadRequest, threadTitle } from './fixing.ts'

const finding: Finding = {
  id: 7,
  severity: 'high',
  title: 'The tag is not pinned to a digest',
  file: 'charts/shop/values-eu.yaml',
  line: 11,
  endLine: 12,
  body: 'A tag can be pushed again with other content.',
  suggestion: '  tag: 1.5.0@sha256:<digest>',
  foundBy: ['security-reviewer'],
  jobIds: ['a1'],
  headSha: null,
  at: '',
}

const thread: Thread = {
  id: 'T_1',
  path: 'charts/shop/values-eu.yaml',
  line: 12,
  side: 'new',
  originalLine: 12,
  startLine: null,
  resolved: false,
  outdated: false,
  diffHunk: '@@ -10,4 +10,5 @@\n+  pullPolicy: IfNotPresent',
  comments: [
    { id: 'C_1', author: 'bo', body: '\n\nUse `Always` here.\nSee the runbook.', createdAt: '', url: '' },
    { id: 'C_2', author: null, body: 'Agreed.', createdAt: '', url: '' },
  ],
}

test('a finding is asked with its place, its text and what you add', () => {
  const asked = findingRequest(finding, '  only in the EU file  ')
  assert.match(asked, /^Fix this review finding\./)
  assert.match(asked, /Finding \(high\): The tag is not pinned to a digest\nWhere: charts\/shop\/values-eu\.yaml:11-12/)
  assert.match(asked, /check it before using it\):\n {2}tag: 1\.5\.0@sha256/)
  assert.ok(asked.endsWith('From the person asking:\nonly in the EU file'))
  assert.ok(!findingRequest({ ...finding, suggestion: null }, '').includes('suggested'))
  assert.match(findingRequest({ ...finding, file: null, line: null }, ''), /Where: the pull request as a whole/)
})

test('a long finding is cut, never what you added', () => {
  const asked = findingRequest({ ...finding, body: 'x'.repeat(20_000) }, 'keep this')
  assert.ok(asked.length <= MAX_REQUEST, String(asked.length))
  assert.ok(asked.endsWith('… (cut)\n\nFrom the person asking:\nkeep this'))
})

test('a thread is asked with everything people said', () => {
  const asked = threadRequest(thread, '')
  assert.match(asked, /Where: charts\/shop\/values-eu\.yaml:12/)
  assert.match(asked, /bo: \n\nUse `Always` here\.\nSee the runbook\.\n\nsomeone: Agreed\./)
  assert.match(asked, /The code it was left on:\n@@ -10,4/)
  assert.match(threadRequest({ ...thread, line: null, outdated: true }, ''), /\(was line 12\)/)
  assert.equal(threadTitle(thread), 'Use `Always` here.')
  assert.equal(threadTitle({ ...thread, comments: [] }), 'the thread on charts/shop/values-eu.yaml')
})

test('the commit message proposed is one short line', () => {
  assert.equal(commitMessageFor('  The tag is\nnot pinned  '), 'Fix: The tag is not pinned')
  const long = commitMessageFor('y'.repeat(200))
  assert.ok(long.length <= 72 && long.endsWith('…'), long)
})

test('a diff line is told by where it is, not only by how it starts', () => {
  const patch = [
    'diff --git a/x.sql b/x.sql',
    'index 1..2 100644',
    '--- a/x.sql',
    '+++ b/x.sql',
    '@@ -1,3 +1,3 @@',
    '--- a comment that goes',
    '+++ odd, but added',
    ' same',
    '\\ No newline at end of file',
    'diff --git a/y b/z',
    'similarity index 90%',
    'rename from y',
    'Binary files a/y and b/z differ',
  ].join('\n')
  assert.deepEqual(patchKinds(patch), ['file', 'meta', 'meta', 'meta', 'hunk', 'del', 'add', 'ctx', 'meta', 'file', 'meta', 'meta', 'meta'])
  assert.deepEqual(patchKinds(''), ['meta'])
})

test('a cut never leaves half of a character', () => {
  const title = commitMessageFor(`${'x'.repeat(64)}\u{1F600}${'y'.repeat(10)}`)
  assert.ok(!/[\uD800-\uDBFF]$/.test(title.slice(0, -1)), title)
  assert.ok(findingRequest({ ...finding, body: '\u{1F600}'.repeat(8000) }, '').isWellFormed())
})
