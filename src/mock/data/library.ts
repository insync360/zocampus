// Library fixtures (Prompt 27): the catalogue and loans. Borrowers are students and staff from the other fixtures.
// Fixed seed, so every reload is identical.
import type { LibraryBook, LibraryLoan } from '../types'
import { students } from './students'
import { addDays, createRng } from './util'

const rng = createRng(2727)

/** Students borrow for 14 days, staff for 30. Late returns cost ₹2 a day. */
export const LOAN_DAYS = 14
export const STAFF_LOAN_DAYS = 30
export const FINE_PER_DAY = 2

const CATALOGUE: [title: string, author: string, category: string, copies: number][] = [
  ['Wings of Fire', 'A. P. J. Abdul Kalam', 'Biography', 4],
  ['Ignited Minds', 'A. P. J. Abdul Kalam', 'Non-fiction', 3],
  ['The Story of My Experiments with Truth', 'M. K. Gandhi', 'Biography', 2],
  ['The Diary of a Young Girl', 'Anne Frank', 'Biography', 2],
  ['Malgudi Days', 'R. K. Narayan', 'Fiction', 3],
  ['Swami and Friends', 'R. K. Narayan', 'Fiction', 3],
  ['The Blue Umbrella', 'Ruskin Bond', 'Fiction', 4],
  ['The Room on the Roof', 'Ruskin Bond', 'Fiction', 2],
  ['Wise and Otherwise', 'Sudha Murty', 'Short stories', 3],
  ["Grandma's Bag of Stories", 'Sudha Murty', 'Short stories', 4],
  ['Panchatantra Tales', 'Vishnu Sharma', 'Folk tales', 5],
  ['Tenali Raman Stories', 'Traditional', 'Folk tales', 3],
  ["Harry Potter and the Philosopher's Stone", 'J. K. Rowling', 'Fiction', 3],
  ['Matilda', 'Roald Dahl', 'Fiction', 2],
  ['Charlie and the Chocolate Factory', 'Roald Dahl', 'Fiction', 3],
  ['The Jungle Book', 'Rudyard Kipling', 'Fiction', 3],
  ['The Adventures of Tom Sawyer', 'Mark Twain', 'Fiction', 2],
  ['The Little Prince', 'Antoine de Saint-Exupéry', 'Fiction', 2],
  ['Gitanjali', 'Rabindranath Tagore', 'Poetry', 2],
  ['The Discovery of India', 'Jawaharlal Nehru', 'History', 2],
  ['India After Gandhi', 'Ramachandra Guha', 'History', 1],
  ['A Concise History of Karnataka', 'Suryanath U. Kamath', 'History', 1],
  ['A Brief History of Time', 'Stephen Hawking', 'Science', 1],
  ['Mathematics, Class 10 (NCERT)', 'NCERT', 'Textbook', 6],
  ['Science, Class 10 (NCERT)', 'NCERT', 'Textbook', 6],
  ['Mathematics, Class 9 (NCERT)', 'NCERT', 'Textbook', 5],
  ['Computer Science with Python, Class 11', 'Sumita Arora', 'Textbook', 3],
  ['R. D. Sharma Mathematics, Class 10', 'R. D. Sharma', 'Reference', 4],
  ['High School English Grammar and Composition', 'Wren and Martin', 'Reference', 4],
  ['Oxford Student Atlas for India', 'Oxford University Press', 'Reference', 3],
  ['Hindi Vyakaran', 'Kamta Prasad Guru', 'Reference', 2],
  ['Physics Olympiad Workbook', 'MTG Editorial Board', 'Reference', 2],
  ['Tinkle Digest 250', 'Anant Pai (ed.)', 'Comics', 5],
  ['Amar Chitra Katha: Shivaji', 'Anant Pai (ed.)', 'Comics', 4],
  ['Our Environment, Class 5 (NCERT)', 'NCERT', 'Textbook', 3],
  ['Kannada Makkala Kathegalu', 'Various', 'Short stories', 2],
]

export const LIBRARY_BOOKS: LibraryBook[] = CATALOGUE.map(([title, author, category, copies], i) => ({
  id: `bk-${String(i + 1).padStart(3, '0')}`,
  title,
  author,
  category,
  copies,
  isbn: `978-81-${rng.int(7000, 8999)}-${rng.int(100, 999)}-${rng.int(0, 9)}`,
}))

const bookId = (title: string) => LIBRARY_BOOKS.find((b) => b.title === title)!.id
const loans: LibraryLoan[] = []

function add(bookIdValue: string, borrowerKind: LibraryLoan['borrowerKind'], borrowerId: string, issuedOn: string, returnedOn?: string, fine?: number) {
  const dueDate = addDays(issuedOn, borrowerKind === 'staff' ? STAFF_LOAN_DAYS : LOAN_DAYS)
  loans.push({ id: `ln-${String(loans.length + 1).padStart(3, '0')}`, bookId: bookIdValue, borrowerKind, borrowerId, issuedOn, dueDate, returnedOn, fine })
}

// Rahul's copy of Wings of Fire was due on 3 Sep: 7 days late on 10 Sep, so ₹14 so far.
add(bookId('Wings of Fire'), 'student', 'stu-rahul', '2026-08-20')
add(bookId('Mathematics, Class 10 (NCERT)'), 'staff', 'stf-priya', '2026-08-25')
add(bookId('Gitanjali'), 'staff', 'stf-anitha', '2026-08-28')

// Other students' loans from 12 Aug to 9 Sep (those issued before 27 Aug are overdue), never more than a book's copies.
const pool = students.filter((s) => s.id !== 'stu-rahul')
for (let n = 0; n < 28; n++) {
  const book = rng.pick(LIBRARY_BOOKS)
  const reader = rng.pick(pool)
  const issuedOn = addDays('2026-08-12', rng.int(0, 28))
  if (loans.filter((l) => l.bookId === book.id && !l.returnedOn).length < book.copies) add(book.id, 'student', reader.id, issuedOn)
}

// Returned earlier: a few came back late and paid the fine.
for (let n = 0; n < 10; n++) {
  const book = rng.pick(LIBRARY_BOOKS)
  const reader = rng.pick(pool)
  const issuedOn = addDays('2026-07-13', rng.int(0, 28))
  const late = rng.chance(0.3) ? rng.int(1, 6) : 0
  add(book.id, 'student', reader.id, issuedOn, addDays(issuedOn, LOAN_DAYS + (late || -rng.int(0, 5))), late * FINE_PER_DAY)
}

export const libraryLoans: LibraryLoan[] = loans
