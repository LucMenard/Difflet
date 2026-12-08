// The people and groups you ask for reviews, per account (connector), kept in this window's storage.
import { create } from 'zustand'
import { EMPTY_BOOK, sanitizeBooks, type Book } from './reviewers'

const KEY = 'leafdiff-reviewers'

function load(): Record<string, Book> {
  try {
    return sanitizeBooks(JSON.parse(localStorage.getItem(KEY) ?? '{}'))
  } catch {
    return {}
  }
}

interface ReviewerBooks {
  books: Record<string, Book>
  /** Changes one account's book */
  change: (connector: string, how: (book: Book) => Book) => void
}

export const useReviewerBooks = create<ReviewerBooks>((set) => ({
  books: load(),
  change: (connector, how) =>
    set((s) => {
      const books = { ...s.books, [connector]: how(s.books[connector] ?? EMPTY_BOOK) }
      try {
        localStorage.setItem(KEY, JSON.stringify(books))
      } catch {
        // Not kept: the book still holds for this window
      }
      return { books }
    }),
}))

export const useBook = (connector: string): Book => useReviewerBooks((s) => s.books[connector] ?? EMPTY_BOOK)
