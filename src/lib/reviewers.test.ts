import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addGroup,
  addPerson,
  EMPTY_BOOK,
  groupPicked,
  MAX_FAVOURITES,
  pickList,
  removePerson,
  requestedLine,
  sanitizeBook,
  sanitizeBooks,
  sendLabel,
  toggleFavourite,
  toggleGroup,
  toggleMember,
  toAsk,
  type Book,
} from './reviewers.ts'

const p = (login: string, name: string | null = null) => ({ login, name })

test('keeps what was stored only where it makes sense', () => {
  const raw = {
    people: [p('ana', 'Ana'), p('ANA'), { login: '../x' }, p('bo', '  '), 'junk'],
    favourites: ['bo', 'ghost', 'bo', 42],
    groups: [{ id: 'g1', name: 'Web', members: ['ana', 'ghost'] }, { id: 'g1', name: 'dup' }, { name: 'no id' }, { id: 'g2', name: 7 }],
  }
  assert.deepEqual(sanitizeBook(raw), {
    people: [p('ana', 'Ana'), p('bo')],
    favourites: ['bo'],
    groups: [
      { id: 'g1', name: 'Web', members: ['ana'] },
      { id: 'g2', name: 'Group', members: [] },
    ],
  })
  assert.deepEqual(sanitizeBook(null), EMPTY_BOOK)
  assert.deepEqual(sanitizeBooks([1]), {})
  assert.deepEqual(Object.keys(sanitizeBooks({ c1: raw, c2: 'x' })), ['c1', 'c2'])
})

test('a person added becomes a favourite while there is room, and leaves every group when removed', () => {
  let book = addPerson(EMPTY_BOOK, p('ana')) as Book
  assert.deepEqual(book.favourites, ['ana'])
  assert.equal(typeof addPerson(book, p('a b')), 'string')
  book = addGroup(book, 'g1')
  book = toggleMember(book, 'g1', 'ana')
  assert.deepEqual(book.groups[0].members, ['ana'])
  book = removePerson(book, 'ANA')
  assert.deepEqual(book, { people: [], favourites: [], groups: [{ id: 'g1', name: 'New group', members: [] }] })

  let full: Book = EMPTY_BOOK
  for (let i = 0; i <= MAX_FAVOURITES; i++) full = addPerson(full, p(`u${i}`)) as Book
  assert.equal(full.people.length, MAX_FAVOURITES + 1)
  assert.equal(full.favourites.length, MAX_FAVOURITES)
  assert.equal(toggleFavourite(full, `u${MAX_FAVOURITES}`), full)
  assert.equal(toggleFavourite(full, 'u0').favourites.length, MAX_FAVOURITES - 1)
})

const book: Book = {
  people: [p('ana', 'Ana Ruiz'), p('bo'), p('kim'), p('old')],
  favourites: ['bo', 'old'],
  groups: [{ id: 'web', name: 'Web', members: ['ana', 'bo', 'kim', 'old'] }],
}

test('the picker offers groups, favourites, then everyone else, never the author nor who is asked', () => {
  const candidates = [p('ana'), p('bo'), p('kim'), p('zed', 'Zed Ng')]
  const list = pickList(book, candidates, 'kim', ['ANA'], '')
  assert.deepEqual(list.groups[0].open, ['bo'])
  assert.deepEqual(list.favourites.map((x) => x.login), ['bo'])
  assert.deepEqual(list.others.map((x) => x.login), ['zed'])

  // Who is on the repository isn't known: the favourites are offered as they are
  assert.deepEqual(pickList(book, null, null, [], '').favourites.map((x) => x.login), ['bo', 'old'])
  // Found by name too, groups by a member's name
  const found = pickList(book, candidates, null, [], 'ruiz')
  assert.deepEqual([found.groups.length, found.favourites.length, found.others.length], [1, 0, 0])
  assert.deepEqual(pickList(book, candidates, null, [], 'zed n').others.map((x) => x.login), ['zed'])
})

test('a group picks all its open people, and unpicks them when all are', () => {
  const open = ['ana', 'bo']
  assert.deepEqual(toggleGroup(['zed', 'bo'], open), ['zed', 'bo', 'ana'])
  assert.equal(groupPicked(open, ['zed', 'bo', 'ana']), true)
  assert.deepEqual(toggleGroup(['zed', 'bo', 'ana'], open), ['zed'])
  assert.equal(groupPicked([], ['zed']), false)
})

test('says who the host asked, and who it left out', () => {
  assert.equal(sendLabel(0), 'Pick someone')
  assert.equal(sendLabel(1), 'Request a review from 1 person')
  assert.equal(sendLabel(3), 'Request a review from 3 people')
  assert.equal(requestedLine('GitHub', ['ana', 'bo'], ['bo', 'Ana', 'tom']), 'Review requested on GitHub from ana, bo.')
  assert.equal(requestedLine('GitLab', ['ana', 'bo'], ['ana']), "Review requested on GitLab from ana. GitLab didn't add bo.")
  assert.equal(requestedLine('GitLab', ['bo'], []), "GitLab didn't add bo.")
})

test('a drop asks each person once, never the author nor anyone already asked', () => {
  assert.deepEqual(toAsk(['nadia', 'Tom', 'karim', 'tom'], 'Karim', ['NADIA']), ['Tom'])
  assert.deepEqual(toAsk(['sofia'], null, []), ['sofia'])
  assert.deepEqual(toAsk(['luc'], 'luc', []), [])
})
