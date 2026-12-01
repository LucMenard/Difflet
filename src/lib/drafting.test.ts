import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Finding, PrFile } from './api.ts'
import { parsePatch } from './diff.ts'
import { draftFromFinding, draftOnRows, suggestionFor } from './drafting.ts'

const PATCH = ['@@ -10,4 +10,5 @@ image:', '   repository: x', '-  tag: 1.4.2', '+  tag: 1.5.0', '+  pullPolicy: IfNotPresent', '   resources: {}'].join('\n')
const rows = parsePatch(PATCH)
const file = { path: 'values.yaml', previousPath: 'old-values.yaml' } as PrFile

test('drafts a comment on a line, a removed line and a range', () => {
  const added = draftOnRows(file, rows, 3, 3, 'x')
  assert.deepEqual([added?.line, added?.side, added?.startLine, added?.oldLine, added?.oldPath], [11, 'new', null, null, 'old-values.yaml'])
  const removed = draftOnRows(file, rows, 2, 2, 'x')
  assert.deepEqual([removed?.line, removed?.side], [11, 'old'])
  const unchanged = draftOnRows(file, rows, 5, 5, 'x')
  assert.deepEqual([unchanged?.line, unchanged?.oldLine], [13, 12])
  // From the removed line 11 to the added line 12: the range starts on the added line 11, the same side as its end
  const range = draftOnRows(file, rows, 2, 4, 'x')
  assert.deepEqual([range?.startLine, range?.startSide, range?.line, range?.side], [11, 'new', 12, 'new'])
  // A removed line replaced in place (old 11, new 11): one line, not a range of the same number
  const replaced = draftOnRows(file, rows, 2, 3, 'x')
  assert.deepEqual([replaced?.startLine, replaced?.line, replaced?.side], [null, 11, 'new'])
  // Ending on a removed line, with only new lines above it: that line alone
  const up = draftOnRows(file, rows, 1, 2, 'x')
  assert.deepEqual([up?.startLine, up?.line, up?.side], [null, 11, 'old'])
  // A range that starts on the hunk header starts on its first line
  assert.equal(draftOnRows(file, rows, 0, 1, 'x')?.startLine, null)
  assert.equal(draftOnRows(file, rows, 0, 0, 'x'), null)
})

test('suggests a change in each host\'s syntax, for lines of the new version only', () => {
  assert.equal(suggestionFor('github', rows, 3, 4), '```suggestion\n  tag: 1.5.0\n  pullPolicy: IfNotPresent\n```')
  assert.equal(suggestionFor('gitlab', rows, 3, 4), '```suggestion:-1+0\n  tag: 1.5.0\n  pullPolicy: IfNotPresent\n```')
  assert.equal(suggestionFor('github', rows, 2, 3), null)
  const ticks = parsePatch('@@ -1 +1 @@\n+a ``` b')
  assert.match(suggestionFor('github', ticks, 1, 1) ?? '', /^````suggestion\n/)
})

test('drafts a finding with its suggestion only when asked', () => {
  const finding = { id: 7, title: 'Tag not pinned', body: 'Pin it.', file: 'values.yaml', line: 11, endLine: null, suggestion: 'tag: x', foundBy: [] } as unknown as Finding
  const plain = draftFromFinding(finding, rows, [file], false)
  assert.deepEqual([plain.path, plain.line, plain.finding, plain.oldPath], ['values.yaml', 11, '7', 'old-values.yaml'])
  assert.equal(plain.body, '**Tag not pinned**\n\nPin it.')
  assert.match(draftFromFinding(finding, rows, [file], true).body, /Suggested change:\n\n```\ntag: x\n```$/)
  const whole = draftFromFinding({ ...finding, file: null, line: null }, undefined, undefined, false)
  assert.deepEqual([whole.path, whole.line], [null, null])
})
