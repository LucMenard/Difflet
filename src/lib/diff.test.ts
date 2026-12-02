import { test } from 'node:test'
import assert from 'node:assert/strict'
import { excerpt, hunkOf, markOf, oldLineOf, parsePatch, placeOf, rowAt, rowShowing, showsLine } from './diff.ts'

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

test('places comments on each side and keeps ranges in a hunk', () => {
  const rows = parsePatch(PATCH)
  // rows: 0 hunk, 1 ctx 10/10, 2 del 11, 3 add 11, 4 add 12, 5 ctx 12/13, 6 hunk, 7 ctx, 8 del 41, 9 note, 10 add 42
  assert.deepEqual(placeOf(rows[2]), { side: 'old', line: 11 })
  assert.deepEqual(placeOf(rows[3]), { side: 'new', line: 11 })
  assert.equal(placeOf(rows[0]), null)
  assert.equal(rowAt(rows, 'old', 11), 2)
  assert.equal(rowAt(rows, 'new', 11), 3)
  assert.equal(rowAt(rows, 'old', 10), -1)
  // A thread can sit on the base side of an unchanged line: it shows under that line
  assert.equal(rowShowing(rows, 'old', 10), rowAt(rows, 'new', 10))
  assert.equal(rowShowing(rows, 'old', 11), 2)
  assert.equal(rowShowing(rows, 'new', 11), 3)
  assert.equal(rowShowing(rows, 'old', 99), -1)
  assert.equal(rowShowing(rows, 'new', 99), -1)
  assert.equal(hunkOf(rows, 4), 0)
  assert.equal(hunkOf(rows, 8), 6)
  assert.match(markOf(PATCH), /^[a-z0-9]+$/)
  assert.notEqual(markOf(PATCH), markOf(PATCH + ' '))
})

test('a diff that ends with a newline has no extra line', () => {
  const rows = parsePatch('@@ -1,2 +1,2 @@\n a\n-b\n+c\n')
  assert.deepEqual(rows.map((r) => r.kind), ['hunk', 'ctx', 'del', 'add'])
  // An empty context line in the middle is a line
  assert.equal(parsePatch('@@ -1,3 +1,3 @@\n a\n\n b').length, 4)
})

test('an empty patch has no rows', () => {
  assert.deepEqual(parsePatch(''), [])
})
