import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Connector, PendingApproval } from './api.ts'
import { prFromKey, titleOf, waiting, whatItRuns } from './approvals.ts'

const github: Connector = { id: 'gh', kind: 'github', name: 'GitHub', web: 'https://github.com', login: 'luc' }
const gitlab: Connector = { id: 'gl', kind: 'gitlab', name: 'GitLab', web: 'https://gitlab.acme.net:8443', login: 'luc' }

const ask = (over: Partial<PendingApproval> = {}): PendingApproval => ({
  id: 'a1',
  kind: 'tool',
  summary: 'Bash',
  toolName: 'Bash',
  input: { command: 'make integration-test' },
  createdAt: 't',
  runId: 'r1',
  runNumber: 3,
  workflowName: 'Review',
  stepId: 'code_review',
  prKey: 'acme/shop#412',
  held: null,
  ...over,
})

test('a key is read as a github.com pull request or one on a host with its port, whichever connector comes first', () => {
  for (const connectors of [[github, gitlab], [gitlab, github]]) {
    assert.deepEqual(prFromKey('acme/shop#412', connectors), { connector: 'gh', repo: 'acme/shop', number: 412 })
    assert.deepEqual(prFromKey('gitlab.acme.net:8443/group/sub/proj#9', connectors), { connector: 'gl', repo: 'group/sub/proj', number: 9 })
  }
})

test('a key that fits no connector gives nothing', () => {
  assert.equal(prFromKey('nonsense', [github]), null)
  assert.equal(prFromKey('other.host/x/y#1', [gitlab]), null)
})

test('an approval names the agent by its step and shows what it runs', () => {
  assert.equal(titleOf(ask()), 'Code review asks permission to use Bash')
  assert.equal(whatItRuns(ask()), 'make integration-test')
  assert.equal(whatItRuns(ask({ input: { file_path: 'src/a.rs' } })), 'src/a.rs')
  assert.equal(titleOf(ask({ kind: 'gate', stepId: 'push-it' })), 'Push it waits for you')
  assert.equal(whatItRuns(ask({ kind: 'gate', summary: 'Push the fix?' })), 'Push the fix?')
})

test('a decision held for undo is no longer waiting', () => {
  const held = ask({ id: 'a2', held: { decision: 'approve', by: 'LeafDiff: luc', until: 't' } })
  assert.deepEqual(waiting([ask(), held]).map((a) => a.id), ['a1'])
})
