import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PrState, PrSummary } from './api.ts'
import { activeCount, ciOf, facets, filterList, followedRepos, groupList, laneList, laneOf, MAX_CHECKED, NO_FILTERS, prKeyOf, sortList, standingCounts, standingOf, STANDINGS, toCheck, type Checks, type Standing } from './listing.ts'

const pr = (over: Partial<PrSummary>): PrSummary => ({
  connector: 'c1',
  repo: 'acme/shop',
  number: 1,
  title: 'A change',
  author: 'ana',
  updatedAt: '2026-11-30T10:00:00Z',
  createdAt: '2026-11-20T10:00:00Z',
  draft: false,
  state: 'open',
  url: 'https://github.com/acme/shop/pull/1',
  comments: 0,
  labels: [],
  checks: null,
  conflicts: false,
  ...over,
})

/** What the host said when asked apart; by default the checks alone, as a server that gives nothing else */
const said = (over: Partial<PrState>): PrState => ({ checks: null, review: null, mergeable: null, ...over })

const items = [
  pr({ number: 1, title: 'Pin the digest', labels: [{ name: 'bug', color: '#d73a4a' }, { name: 'infra', color: null }], updatedAt: '2026-11-30T10:00:00Z' }),
  pr({ number: 2, title: 'Bump chart', author: 'bo', draft: true, updatedAt: '2026-11-30T12:00:00Z', createdAt: '2026-11-29T10:00:00Z' }),
  pr({ repo: 'acme/infra', number: 9, title: 'Move the node pool', author: 'bo', labels: [{ name: 'infra', color: '#0052cc' }], updatedAt: '2026-11-28T10:00:00Z', createdAt: '2026-11-10T10:00:00Z' }),
  pr({ connector: 'c2', repo: 'team/charts', number: 5, title: 'Raise memory', author: 'mina', checks: 'PENDING', updatedAt: '2026-11-29T10:00:00Z' }),
]
const checks: Checks = { [prKeyOf(items[0])]: said({ checks: 'FAILURE' }), [prKeyOf(items[2])]: said({ checks: 'SUCCESS' }) }
const numbers = (list: PrSummary[]) => list.map((p) => p.number)

test('reads checks into four words, the asked ones before the list\'s own', () => {
  assert.deepEqual(['SUCCESS', 'FAILURE', 'ERROR', 'PENDING', 'EXPECTED', null, 'odd'].map(ciOf), ['passing', 'failing', 'failing', 'running', 'running', 'none', 'none'])
})

test('filters by repository, label, author, checks, drafts and words', () => {
  assert.deepEqual(numbers(filterList(items, checks, NO_FILTERS)), [1, 2, 9, 5])
  assert.deepEqual(numbers(filterList(items, checks, { ...NO_FILTERS, repos: ['c1/acme/shop'] })), [1, 2])
  assert.deepEqual(numbers(filterList(items, checks, { ...NO_FILTERS, repos: ['c1/acme/infra', 'c2/team/charts'] })), [9, 5])
  // Every label asked for
  assert.deepEqual(numbers(filterList(items, checks, { ...NO_FILTERS, labels: ['infra'] })), [1, 9])
  assert.deepEqual(numbers(filterList(items, checks, { ...NO_FILTERS, labels: ['infra', 'bug'] })), [1])
  assert.deepEqual(numbers(filterList(items, checks, { ...NO_FILTERS, authors: ['bo', 'mina'] })), [2, 9, 5])
  assert.deepEqual(numbers(filterList(items, checks, { ...NO_FILTERS, ci: 'failing' })), [1])
  assert.deepEqual(numbers(filterList(items, checks, { ...NO_FILTERS, ci: 'running' })), [5])
  assert.deepEqual(numbers(filterList(items, checks, { ...NO_FILTERS, ci: 'none' })), [2])
  assert.deepEqual(numbers(filterList(items, checks, { ...NO_FILTERS, hideDrafts: true })), [1, 9, 5])
  assert.deepEqual(numbers(filterList(items, checks, { ...NO_FILTERS, text: 'INFRA bo' })), [9])
  assert.deepEqual(numbers(filterList(items, checks, { ...NO_FILTERS, text: 'shop#2' })), [2])
  // GitLab's way of writing a number
  assert.deepEqual(numbers(filterList(items, checks, { ...NO_FILTERS, text: '!5' })), [5])
  assert.equal(activeCount(NO_FILTERS), 0)
  assert.equal(activeCount({ text: ' x ', repos: ['a'], labels: ['b', 'c'], authors: [], ci: 'failing', standings: ['conflicts', 'draft'], statuses: ['done'], hideDrafts: true }), 9)
})

test('filters by where pull requests stand, any of those chosen', () => {
  const list = [pr({ number: 1 }), pr({ number: 2 }), pr({ number: 3 }), pr({ number: 4, draft: true }), pr({ number: 5 }), pr({ connector: 'c2', number: 6, conflicts: true })]
  const told: Checks = {
    [prKeyOf(list[0])]: said({ review: 'APPROVED', mergeable: 'MERGEABLE', checks: 'SUCCESS' }),
    [prKeyOf(list[1])]: said({ review: 'APPROVED', mergeable: 'MERGEABLE', checks: 'PENDING' }),
    [prKeyOf(list[2])]: said({ review: 'REVIEW_REQUIRED', mergeable: 'CONFLICTING' }),
    [prKeyOf(list[3])]: said({ review: 'APPROVED', mergeable: 'MERGEABLE' }),
  }
  const kept = (standings: Standing[]) => numbers(filterList(list, told, { ...NO_FILTERS, standings }))
  assert.deepEqual(kept([]), [1, 2, 3, 4, 5, 6])
  assert.deepEqual(kept(['mergeable']), [1])
  assert.deepEqual(kept(['approved']), [2])
  // From the host asked, or from the list itself
  assert.deepEqual(kept(['conflicts']), [3, 6])
  assert.deepEqual(kept(['mergeable', 'draft']), [1, 4])
  // What nothing was said of is found as such, never as pending
  assert.deepEqual(kept(['pending']), [])
  assert.deepEqual(kept(['unknown']), [5])
  // With the other filters, all must hold
  assert.deepEqual(numbers(filterList(list, told, { ...NO_FILTERS, standings: ['conflicts'], repos: ['c2/acme/shop'] })), [6])
  // What the panel offers: where at least one stands, in the overview's order
  assert.deepEqual(standingCounts(list, told), [{ id: 'conflicts', count: 2 }, { id: 'approved', count: 1 }, { id: 'mergeable', count: 1 }, { id: 'draft', count: 1 }, { id: 'unknown', count: 1 }])
  assert.deepEqual(standingCounts([], told), [])
})

test('orders without changing the list given', () => {
  assert.deepEqual(numbers(sortList(items, 'updated', checks)), [2, 1, 5, 9])
  assert.deepEqual(numbers(sortList(items, 'updatedOldest', checks)), [9, 5, 1, 2])
  assert.deepEqual(numbers(sortList(items, 'created', checks)), [2, 1, 5, 9])
  assert.deepEqual(numbers(sortList(items, 'repo', checks)), [9, 2, 1, 5])
  assert.deepEqual(numbers(sortList(items, 'author', checks)), [1, 2, 9, 5])
  // Failing, then running, then passing, then none
  assert.deepEqual(numbers(sortList(items, 'ci', checks)), [1, 5, 9, 2])
  assert.deepEqual(numbers(items), [1, 2, 9, 5])
  // Dates written differently by another host, and one that can't be read
  const mixed = [pr({ number: 1, updatedAt: '2026-11-30T10:00:00.500Z' }), pr({ number: 2, updatedAt: '2026-11-30T12:00:00+02:00' }), pr({ number: 3, updatedAt: '' })]
  assert.deepEqual(numbers(sortList(mixed, 'updated', {})), [1, 2, 3])
  assert.deepEqual(numbers(sortList(mixed, 'updatedOldest', {})), [3, 2, 1])
})

test('says what the list can be filtered by', () => {
  const f = facets(items)
  assert.deepEqual(f.repos.map((r) => [r.key, r.count]), [['c1/acme/shop', 2], ['c1/acme/infra', 1], ['c2/team/charts', 1]])
  assert.deepEqual(f.labels.map((l) => [l.name, l.color, l.count]), [['infra', '#0052cc', 2], ['bug', '#d73a4a', 1]])
  assert.deepEqual(f.authors.map((a) => [a.name, a.count]), [['bo', 2], ['ana', 1], ['mina', 1]])
})

test('groups the list by repository, in the order the list gives them', () => {
  const groups = groupList(sortList(items, 'updated', checks), checks)
  // The repository of the first pull request comes first; each keeps the list's order
  assert.deepEqual(groups.map((g) => [g.key, numbers(g.items)]), [['c1/acme/shop', [2, 1]], ['c2/team/charts', [5]], ['c1/acme/infra', [9]]])
  assert.deepEqual(groupList(sortList(items, 'repo', checks), checks).map((g) => g.repo), ['acme/infra', 'acme/shop', 'team/charts'])
  const shop = groups[0]
  const known = (counts: Record<string, number>) => Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0))
  assert.deepEqual([shop.connector, shop.repo, shop.total], ['c1', 'acme/shop', 2])
  // Nothing was said of the reviews: the draft is a draft, the other isn't said to be waiting
  assert.deepEqual(known(shop.counts), { draft: 1, unknown: 1 })
  assert.deepEqual(shop.ci, { failing: 1, running: 0, passing: 0, none: 1 })
  // The list's own checks count as the asked ones do
  assert.equal(groups[1].ci.running, 1)
  assert.equal(groups[2].ci.passing, 1)
  // Every pull request is counted once, in both
  for (const g of groups) {
    assert.equal(Object.values(g.counts).reduce((a, b) => a + b, 0), g.items.length)
    assert.equal(Object.values(g.ci).reduce((a, b) => a + b, 0), g.items.length)
    assert.deepEqual(Object.keys(g.counts), STANDINGS)
  }
})

test('says where a pull request stands, and never guesses', () => {
  const one = pr({})
  const key = prKeyOf(one)
  const standing = (state: Partial<PrState> | null, over: Partial<PrSummary> = {}): Standing => standingOf(pr(over), state ? { [key]: said(state) } : {})
  // Reviews
  assert.equal(standing({ review: 'REVIEW_REQUIRED', mergeable: 'MERGEABLE' }), 'pending')
  assert.equal(standing({ review: 'NONE', mergeable: 'MERGEABLE' }), 'pending')
  assert.equal(standing({ review: 'CHANGES_REQUESTED', mergeable: 'MERGEABLE', checks: 'SUCCESS' }), 'changes')
  // Approved is ready to merge only when it merges cleanly and no check fails or runs
  assert.equal(standing({ review: 'APPROVED', mergeable: 'MERGEABLE', checks: 'SUCCESS' }), 'mergeable')
  assert.equal(standing({ review: 'APPROVED', mergeable: 'MERGEABLE' }), 'mergeable')
  assert.equal(standing({ review: 'APPROVED', mergeable: 'MERGEABLE', checks: 'FAILURE' }), 'approved')
  assert.equal(standing({ review: 'APPROVED', mergeable: 'MERGEABLE', checks: 'PENDING' }), 'approved')
  assert.equal(standing({ review: 'APPROVED', mergeable: 'UNKNOWN', checks: 'SUCCESS' }), 'approved')
  assert.equal(standing({ review: 'APPROVED', mergeable: null, checks: 'SUCCESS' }), 'approved')
  // The list's own checks count for it too
  assert.equal(standing({ review: 'APPROVED', mergeable: 'MERGEABLE' }, { checks: 'FAILURE' }), 'approved')
  // Conflicts come before the reviews, from the host asked or from the list itself
  assert.equal(standing({ review: 'APPROVED', mergeable: 'CONFLICTING', checks: 'SUCCESS' }), 'conflicts')
  assert.equal(standing({ review: 'CHANGES_REQUESTED', mergeable: 'CONFLICTING' }), 'conflicts')
  assert.equal(standing(null, { conflicts: true }), 'conflicts')
  // A draft is a draft whatever else is said
  assert.equal(standing({ review: 'APPROVED', mergeable: 'CONFLICTING' }, { draft: true }), 'draft')
  // Nothing said of the reviews (a host that gives the checks only, GitLab, not asked yet): unknown, not waiting
  assert.equal(standing({ checks: 'SUCCESS' }), 'unknown')
  assert.equal(standing({ mergeable: 'MERGEABLE' }), 'unknown')
  assert.equal(standing({ review: 'SOMETHING_NEW' }), 'unknown')
  assert.equal(standing(null), 'unknown')
  // Closed ones by how they ended, whatever was said while they were open
  assert.equal(standing({ review: 'APPROVED', mergeable: 'CONFLICTING' }, { state: 'merged' }), 'merged')
  assert.equal(standing(null, { state: 'closed', draft: true }), 'closed')
})

test('a group counts what the filters left, and says how many there were', () => {
  const left = filterList(items, checks, { ...NO_FILTERS, hideDrafts: true })
  const groups = groupList(left, checks, items)
  assert.deepEqual(groups.map((g) => [g.repo, g.items.length, g.total, g.counts.draft]), [['acme/shop', 1, 2, 0], ['acme/infra', 1, 1, 0], ['team/charts', 1, 1, 0]])
  // A repository the filters emptied has no group
  assert.deepEqual(groupList(filterList(items, checks, { ...NO_FILTERS, authors: ['mina'] }), checks, items).map((g) => g.repo), ['team/charts'])
  assert.deepEqual(groupList([], checks, items), [])
})

test('the same name on two connectors makes two groups, and closed ones count by how they ended', () => {
  const twice = [pr({ number: 1 }), pr({ connector: 'c2', number: 1 }), pr({ number: 2, state: 'merged' }), pr({ number: 3, state: 'closed', draft: true })]
  // Checks left from when they were open say nothing of a closed one
  const stale: Checks = { [prKeyOf(twice[2])]: said({ checks: 'FAILURE' }) }
  const groups = groupList(twice, stale)
  assert.deepEqual(groups.map((g) => [g.key, g.items.length]), [['c1/acme/shop', 3], ['c2/acme/shop', 1]])
  assert.deepEqual(Object.entries(groups[0].counts).filter(([, n]) => n > 0), [['unknown', 1], ['merged', 1], ['closed', 1]])
  // Only the open one has checks to count
  assert.deepEqual(groups[0].ci, { failing: 0, running: 0, passing: 0, none: 1 })
})

test('follows each repository once, the linked ones first, in a steady order', () => {
  const linked = [{ connector: 'c1', repo: 'acme/zeta' }]
  const seen = [
    { connector: 'c2', repo: 'team/charts' },
    { connector: 'c1', repo: 'acme/shop' },
    { connector: 'c1', repo: 'Acme/Zeta' },
    { connector: 'c1', repo: 'acme/infra' },
  ]
  const repos = followedRepos(linked, seen)
  assert.deepEqual(repos, { c1: ['acme/zeta', 'acme/infra', 'acme/shop'], c2: ['team/charts'] })
  assert.equal(JSON.stringify(repos), JSON.stringify(followedRepos(linked, [...seen].reverse())))
})

test('asks for the checks of the open pull requests, the most recent first, up to a limit', () => {
  const groups = toCheck(items, (p) => p.connector === 'c1')
  assert.deepEqual(groups.map((g) => [g.connector, numbers(g.prs), g.more]), [['c1', [2, 1, 9], false]])
  assert.equal(toCheck([pr({ state: 'merged' })], () => true).length, 0)
  const many = Array.from({ length: MAX_CHECKED + 5 }, (_, i) => pr({ number: i + 1, updatedAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString() }))
  const [group] = toCheck(many, () => true)
  assert.equal(group.prs.length, MAX_CHECKED)
  assert.equal(group.more, true)
  // The newest are the ones kept
  assert.equal(group.prs[0].number, MAX_CHECKED + 5)
})

test('puts a pull request in one column of the board, what holds it back first', () => {
  const key = prKeyOf(pr({}))
  const lane = (state: Partial<PrState> | null, over: Partial<PrSummary> = {}) => laneOf(pr(over), state ? { [key]: said(state) } : {})
  assert.equal(lane(null), 'review')
  assert.equal(lane({ review: 'REVIEW_REQUIRED' }), 'review')
  assert.equal(lane({ review: 'APPROVED' }, { draft: true }), 'review')
  assert.equal(lane({ review: 'CHANGES_REQUESTED' }), 'changes')
  assert.equal(lane({ review: 'APPROVED', mergeable: 'MERGEABLE', checks: 'SUCCESS' }), 'approved')
  assert.equal(lane({ review: 'APPROVED' }), 'approved')
  // Conflicts and a failing CI come before the reviews
  assert.equal(lane({ review: 'APPROVED', mergeable: 'CONFLICTING' }), 'blocked')
  assert.equal(lane({ review: 'CHANGES_REQUESTED', checks: 'FAILURE' }), 'blocked')
  assert.equal(lane(null, { checks: 'ERROR' }), 'blocked')
  assert.equal(lane(null, { state: 'merged' }), 'closed')
  assert.equal(lane({ checks: 'FAILURE' }, { state: 'closed' }), 'closed')
})

test('the board keeps its four open columns, and Closed only when it holds some', () => {
  const ids = (list: PrSummary[], c: Checks = {}) => laneList(list, c).map((l) => `${l.id}:${l.items.map((p) => p.number).join(',')}`)
  assert.deepEqual(ids([pr({ number: 1 }), pr({ number: 2, checks: 'FAILURE' })]), ['review:1', 'changes:', 'approved:', 'blocked:2'])
  assert.deepEqual(ids([pr({ number: 1 }), pr({ number: 3, state: 'merged' })]), ['review:1', 'changes:', 'approved:', 'blocked:', 'closed:3'])
  // Done: closed ones only
  assert.deepEqual(ids([pr({ number: 3, state: 'merged' }), pr({ number: 4, state: 'closed' })]), ['closed:3,4'])
  assert.deepEqual(ids([]), ['review:', 'changes:', 'approved:', 'blocked:'])
})
