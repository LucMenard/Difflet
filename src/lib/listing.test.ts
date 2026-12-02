import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PrSummary } from './api.ts'
import { activeCount, ciOf, facets, filterList, followedRepos, MAX_CHECKED, NO_FILTERS, prKeyOf, sortList, toCheck, type Checks } from './listing.ts'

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
  ...over,
})

const items = [
  pr({ number: 1, title: 'Pin the digest', labels: [{ name: 'bug', color: '#d73a4a' }, { name: 'infra', color: null }], updatedAt: '2026-11-30T10:00:00Z' }),
  pr({ number: 2, title: 'Bump chart', author: 'bo', draft: true, updatedAt: '2026-11-30T12:00:00Z', createdAt: '2026-11-29T10:00:00Z' }),
  pr({ repo: 'acme/infra', number: 9, title: 'Move the node pool', author: 'bo', labels: [{ name: 'infra', color: '#0052cc' }], updatedAt: '2026-11-28T10:00:00Z', createdAt: '2026-11-10T10:00:00Z' }),
  pr({ connector: 'c2', repo: 'team/charts', number: 5, title: 'Raise memory', author: 'mina', checks: 'PENDING', updatedAt: '2026-11-29T10:00:00Z' }),
]
const checks: Checks = { [prKeyOf(items[0])]: 'FAILURE', [prKeyOf(items[2])]: 'SUCCESS' }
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
  assert.equal(activeCount({ text: ' x ', repos: ['a'], labels: ['b', 'c'], authors: [], ci: 'failing', hideDrafts: true }), 6)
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
