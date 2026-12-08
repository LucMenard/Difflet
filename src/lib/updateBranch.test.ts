import assert from 'node:assert/strict'
import { test } from 'node:test'
import { updateOffer, type Behind } from './updateBranch.ts'

const HEAD = 'a'.repeat(40)
const github: Behind = { behind: 3, conflicts: false, headSha: HEAD, baseRef: 'main', methods: ['merge', 'rebase'] }
const offer = (over: Partial<Parameters<typeof updateOffer>[0]> = {}) =>
  updateOffer({ behind: github, headSha: HEAD, open: true, author: 'Luc', login: 'luc', remembered: null, busy: null, ...over })

test('offers nothing when the pull request is up to date, closed, or the answer is about another head', () => {
  assert.equal(offer({ behind: { ...github, behind: 0 } }), null)
  assert.equal(offer({ open: false }), null)
  assert.equal(offer({ headSha: 'b'.repeat(40) }), null)
})

test('on your own pull request: both ways, merge by default, the remembered one first', () => {
  const own = offer()!
  assert.equal(own.label, '3 commits behind main')
  assert.deepEqual(own.choices, [{ method: 'merge', off: null }, { method: 'rebase', off: null }])
  assert.equal(own.chosen, 'merge')
  assert.equal(own.warning, null)
  assert.equal(offer({ remembered: 'rebase' })!.chosen, 'rebase')
  assert.equal(offer({ behind: { ...github, behind: 1 } })!.label, '1 commit behind main')
})

test("on someone else's: merge only, with a warning, whatever was remembered", () => {
  const theirs = offer({ author: 'ana', remembered: 'rebase' })!
  assert.equal(theirs.chosen, 'merge')
  assert.match(theirs.choices[1].off!, /rewrites ana's branch/)
  assert.equal(theirs.warning, "Adds a merge commit to ana's branch")
  assert.equal(theirs.off, null)
})

test('GitLab rebases only: offered on your own merge request, not on others', () => {
  const gitlab: Behind = { ...github, methods: ['rebase'] }
  assert.equal(offer({ behind: gitlab })!.chosen, 'rebase')
  const theirs = offer({ behind: gitlab, author: 'ana' })!
  assert.equal(theirs.chosen, null)
  assert.match(theirs.off!, /rebase only/)
})

test('conflicts and a busy pull request turn the button off, conflicts first', () => {
  assert.match(offer({ behind: { ...github, conflicts: true }, busy: 'An agent is working' })!.off!, /conflicts with main/)
  assert.equal(offer({ busy: 'An agent is working' })!.off, 'An agent is working')
  assert.equal(offer({ behind: { ...github, conflicts: null } })!.conflicts, false)
})
