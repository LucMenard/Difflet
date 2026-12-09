// Reviewers you ask often: favourite people and groups, per account, kept on this computer. A group is a name and
// its people; picking it in the picker picks every one of them who can be asked.
// No imports with `@/`: the tests run with Node alone.

export interface Person {
  login: string
  name: string | null
}

export interface Group {
  id: string
  name: string
  /** Logins */
  members: string[]
}

/** One account's people and groups */
export interface Book {
  /** Everyone added, favourite or not */
  people: Person[]
  /** Logins, shown first in the picker */
  favourites: string[]
  groups: Group[]
}

export const MAX_PEOPLE = 60
export const MAX_FAVOURITES = 12
export const MAX_GROUPS = 12
export const MAX_MEMBERS = 30

export const EMPTY_BOOK: Book = { people: [], favourites: [], groups: [] }

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const has = (list: string[], login: string) => list.some((l) => same(l, login))
const LOGIN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/

export const isLogin = (s: unknown): s is string => typeof s === 'string' && LOGIN.test(s)

function logins(raw: unknown, known: Person[], max: number): string[] {
  const out: string[] = []
  for (const l of Array.isArray(raw) ? raw : []) if (isLogin(l) && !has(out, l) && known.some((p) => same(p.login, l))) out.push(l)
  return out.slice(0, max)
}

/** What was stored, kept only where it makes sense: people once each, favourites and members among them */
export function sanitizeBook(raw: unknown): Book {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const people: Person[] = []
  for (const p of Array.isArray(r.people) ? r.people : []) {
    const login = (p as Person | null)?.login
    const name = (p as Person | null)?.name
    if (isLogin(login) && !people.some((x) => same(x.login, login))) people.push({ login, name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 100) : null })
  }
  const kept = people.slice(0, MAX_PEOPLE)
  const groups: Group[] = []
  for (const g of Array.isArray(r.groups) ? r.groups : []) {
    const { id, name, members } = (g ?? {}) as Partial<Group>
    if (typeof id !== 'string' || !id || groups.some((x) => x.id === id)) continue
    groups.push({ id, name: typeof name === 'string' ? name.slice(0, 60) : 'Group', members: logins(members, kept, MAX_MEMBERS) })
  }
  return { people: kept, favourites: logins(r.favourites, kept, MAX_FAVOURITES), groups: groups.slice(0, MAX_GROUPS) }
}

export function sanitizeBooks(raw: unknown): Record<string, Book> {
  const out: Record<string, Book> = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const [k, v] of Object.entries(raw)) out[k] = sanitizeBook(v)
  return out
}

/** Adds a person, who becomes a favourite while there is room; or why they can't be added */
export function addPerson(book: Book, person: Person): Book | string {
  if (!isLogin(person.login)) return `Not a username: ${person.login}`
  if (book.people.some((p) => same(p.login, person.login))) {
    return has(book.favourites, person.login) || book.favourites.length >= MAX_FAVOURITES ? book : { ...book, favourites: [...book.favourites, person.login] }
  }
  if (book.people.length >= MAX_PEOPLE) return `At most ${MAX_PEOPLE} people: remove someone first`
  return {
    ...book,
    people: [...book.people, { login: person.login, name: person.name }],
    favourites: book.favourites.length < MAX_FAVOURITES ? [...book.favourites, person.login] : book.favourites,
  }
}

/** Takes a person out: of the favourites and of every group too */
export function removePerson(book: Book, login: string): Book {
  return {
    people: book.people.filter((p) => !same(p.login, login)),
    favourites: book.favourites.filter((l) => !same(l, login)),
    groups: book.groups.map((g) => ({ ...g, members: g.members.filter((l) => !same(l, login)) })),
  }
}

export function toggleFavourite(book: Book, login: string): Book {
  if (has(book.favourites, login)) return { ...book, favourites: book.favourites.filter((l) => !same(l, login)) }
  if (book.favourites.length >= MAX_FAVOURITES) return book
  return { ...book, favourites: [...book.favourites, login] }
}

export function toggleMember(book: Book, groupId: string, login: string): Book {
  return {
    ...book,
    groups: book.groups.map((g) => {
      if (g.id !== groupId) return g
      if (has(g.members, login)) return { ...g, members: g.members.filter((l) => !same(l, login)) }
      return g.members.length >= MAX_MEMBERS ? g : { ...g, members: [...g.members, login] }
    }),
  }
}

export function addGroup(book: Book, id: string, name = 'New group'): Book {
  return book.groups.length >= MAX_GROUPS ? book : { ...book, groups: [...book.groups, { id, name, members: [] }] }
}

export const renameGroup = (book: Book, id: string, name: string): Book => ({ ...book, groups: book.groups.map((g) => (g.id === id ? { ...g, name: name.slice(0, 60) } : g)) })
export const removeGroup = (book: Book, id: string): Book => ({ ...book, groups: book.groups.filter((g) => g.id !== id) })

/** A group in the picker: its people, and those of them who can be asked now */
export interface PickGroup {
  group: Group
  /** Who can be asked: not the author, not asked already, on the repository when that is known */
  open: string[]
}

export interface PickList {
  groups: PickGroup[]
  favourites: Person[]
  others: Person[]
}

/**
 * What the picker offers, filtered by what is typed: groups first, then favourites, then everyone else on the repository.
 * `candidates` is who can be asked on the repository, or null when it isn't known: then favourites are offered as they are.
 * `asked` are the logins asked already and waiting; the author is never offered.
 */
export function pickList(book: Book, candidates: Person[] | null, author: string | null, asked: string[], find: string): PickList {
  const can = (login: string) => !(author && same(login, author)) && !has(asked, login) && (!candidates || candidates.some((c) => same(c.login, login)))
  const q = find.trim().toLowerCase()
  const matches = (p: Person) => !q || p.login.toLowerCase().includes(q) || !!p.name?.toLowerCase().includes(q)
  const person = (login: string): Person => book.people.find((p) => same(p.login, login)) ?? candidates?.find((c) => same(c.login, login)) ?? { login, name: null }
  const favourites = book.favourites.map(person).filter((p) => can(p.login) && matches(p))
  const others = (candidates ?? []).filter((c) => can(c.login) && !has(book.favourites, c.login) && matches(c))
  const groups = book.groups
    .filter((g) => !q || g.name.toLowerCase().includes(q) || g.members.some((m) => matches(person(m))))
    .map((group) => ({ group, open: group.members.filter(can) }))
  return { groups, favourites, others }
}

/** Whether all of a group's open people are picked: a group with no one open is never picked */
export const groupPicked = (open: string[], picked: string[]) => open.length > 0 && open.every((l) => has(picked, l))

/** Picking a group picks every one of its open people; picking it again, when all are, unpicks them */
export function toggleGroup(picked: string[], open: string[]): string[] {
  if (groupPicked(open, picked)) return picked.filter((l) => !has(open, l))
  return [...picked, ...open.filter((l) => !has(picked, l))]
}

export const togglePerson = (picked: string[], login: string): string[] => (has(picked, login) ? picked.filter((l) => !same(l, login)) : [...picked, login])

export const sendLabel = (n: number) => (n === 0 ? 'Pick someone' : `Request a review from ${n} ${n === 1 ? 'person' : 'people'}`)

/** What is said once the host took the request: who it asks, and who of those picked it left out */
export function requestedLine(host: string, picked: string[], nowAsked: string[]): string {
  const got = picked.filter((l) => has(nowAsked, l))
  const left = picked.filter((l) => !has(nowAsked, l))
  return [got.length ? `Review requested on ${host} from ${got.join(', ')}.` : '', left.length ? `${host} didn't add ${left.join(', ')}.` : ''].filter(Boolean).join(' ')
}

/** Who a drop on a group or a person asks: each once, never the author, nor anyone already asked */
export function toAsk(logins: string[], author: string | null, asked: string[]): string[] {
  const out: string[] = []
  for (const l of logins) if (!(author && same(l, author)) && !has(asked, l) && !has(out, l)) out.push(l)
  return out
}
