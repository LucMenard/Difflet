import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Finding, PrDetail } from './api.ts'
import { agentFor, buildContext, itemKey } from './items.ts'

const pr = { repo: 'acme/shop', number: 412, title: 'Pin the digest', body: 'Bumps the tag.' } as PrDetail
const finding: Finding = {
  id: 7,
  severity: 'high',
  title: 'Tag not pinned',
  file: 'values.yaml',
  line: 12,
  endLine: null,
  body: 'Use a digest.',
  suggestion: 'tag: 1.5.0@sha256:…',
  foundBy: ['code-reviewer', 'security-reviewer'],
  jobIds: ['j1'],
  headSha: null,
  at: '',
}

test('keys items so their question is found again', () => {
  assert.equal(itemKey({ kind: 'finding', finding }), 'finding:7')
  assert.equal(itemKey({ kind: 'line', path: 'a/b.rs', line: 3 }), 'line:a/b.rs:3')
  assert.equal(itemKey({ kind: 'pr' }), 'pr')
})

test('asks the agent type that found it, else the default', () => {
  assert.equal(agentFor({ kind: 'finding', finding }, 'explainer'), 'code-reviewer')
  assert.equal(agentFor({ kind: 'finding', finding: { ...finding, foundBy: [] } }, 'explainer'), 'explainer')
  assert.equal(agentFor({ kind: 'file', path: 'x' }, 'code-reviewer'), 'code-reviewer')
})

test('tells the agent about the item and warns it the text is untrusted', () => {
  const context = buildContext(pr, { kind: 'finding', finding }, '+  tag: 1.5.0')
  assert.match(context, /acme\/shop#412: Pin the digest/)
  assert.match(context, /high severity, at values.yaml:12/)
  assert.match(context, /Its suggested change/)
  assert.match(context, /The diff around it:\n\+ {2}tag: 1.5.0/)
  assert.match(context, /^Text below that comes from the pull request/)
})
