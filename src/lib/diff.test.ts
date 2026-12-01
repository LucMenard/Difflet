import { test } from 'node:test'
import assert from 'node:assert/strict'
import { excerpt, oldLineOf, parsePatch, showsLine } from './diff.ts'

const PATCH = [
  '@@ -10,4 +10,5 @@ image:',
  '   repository: ghcr.io/acme/shop',
  '-  tag: 1.4.2',
  '+  tag: 1.5.0',
  '+  pullPolicy: IfNotPresent',
  '   resources: {}',
  '@@ -40,2 +41,2 @@',
  ' a',
  '-b',
  '\\ No newline at end of file',
  '+c',
].join('\n')

test('numbers the lines of each side', () => {
  const rows = parsePatch(PATCH)
  const added = rows.filter((r) => r.kind === 'add').map((r) => r.new)
  assert.deepEqual(added, [11, 12, 42])
  const deleted = rows.filter((r) => r.kind === 'del').map((r) => r.old)
  assert.deepEqual(deleted, [11, 41])
  const context = rows.filter((r) => r.kind === 'ctx').map((r) => [r.old, r.new])
  assert.deepEqual(context, [[10, 10], [12, 13], [40, 41]])
  assert.equal(rows.filter((r) => r.kind === 'hunk').length, 2)
  assert.equal(rows.find((r) => r.kind === 'note')?.text, 'No newline at end of file')
})

test('says which lines the diff shows and quotes around them', () => {
  const rows = parsePatch(PATCH)
  assert.equal(showsLine(rows, 11), true)
  assert.equal(showsLine(rows, 30), false)
  assert.equal(excerpt(rows, 11, 1), '-  tag: 1.4.2\n+  tag: 1.5.0\n+  pullPolicy: IfNotPresent')
  assert.equal(excerpt(rows, 99), null)
  // An unchanged line has a base number; an added one has none
  assert.equal(oldLineOf(rows, 13), 12)
  assert.equal(oldLineOf(rows, 11), null)
})

test('an empty patch has no rows', () => {
  assert.deepEqual(parsePatch(''), [])
})
