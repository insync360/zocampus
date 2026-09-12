import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { BookPlus, Send, Undo2 } from 'lucide-react'
import { formatDate, formatINR, parseISODate } from '@/lib/format'
import {
  FINE_PER_DAY,
  findStudentByAdmissionNo,
  fullName,
  getActiveLoans,
  getLibraryBook,
  getLibraryBooks,
  getLoanBorrower,
  getOverdueLoans,
  LOAN_DAYS,
  loanFine,
  loanOverdueDays,
  sectionLabel,
  TODAY_ISO,
  type LibraryLoan,
} from '@/mock'
import { useDataStore } from '@/store'
import { Avatar, DataTable, Dialog, EmptyState, FilterBar, MoneyText, SectionCard, StatusPill, toast, type Column, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

type BookRow = ReturnType<typeof getLibraryBooks>[number]

const day = (iso: string) => formatDate(parseISODate(iso))
function plusDays(iso: string, n: number) {
  const d = parseISODate(iso)
  d.setDate(d.getDate() + n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
/** "7 days × ₹2" */
const fineWorking = (loan: LibraryLoan) => `${loanOverdueDays(loan)} ${loanOverdueDays(loan) === 1 ? 'day' : 'days'} × ${formatINR(FINE_PER_DAY)}`

/** The catalogue with copies and what's on the shelf. */
export function CatalogueTab() {
  const [filters, setFilters] = useState<FilterValues>({})
  const books = getLibraryBooks()
  const categories = [...new Set(books.map((b) => b.category))].sort()
  const q = String(filters.q ?? '').toLowerCase()
  const rows = books.filter((b) => (!q || `${b.title} ${b.author} ${b.isbn}`.toLowerCase().includes(q)) && (!filters.category || b.category === filters.category))

  const columns: Column<BookRow>[] = [
    {
      id: 'title',
      header: 'Title',
      accessor: (b) => b.title,
      sortable: true,
      hideable: false,
      cell: (b) => (
        <span>
          <span className="block font-semibold text-ink">{b.title}</span>
          <span className="block text-xs text-ink3">{b.category}</span>
        </span>
      ),
    },
    { id: 'author', header: 'Author', accessor: (b) => b.author, sortable: true },
    { id: 'isbn', header: 'ISBN', accessor: (b) => b.isbn, cell: (b) => <span className="tabular-nums text-ink2">{b.isbn}</span> },
    { id: 'copies', header: 'Copies', align: 'right', accessor: (b) => b.copies, sortable: true },
    {
      id: 'available',
      header: 'Available',
      align: 'right',
      accessor: (b) => b.available,
      sortable: true,
      cell: (b) =>
        b.available === 0 ? (
          <StatusPill variant="bad" size="sm">
            All out
          </StatusPill>
        ) : (
          <span className="font-semibold tabular-nums">{b.available}</span>
        ),
    },
  ]

  return (
    <DataTable
      label="Library catalogue"
      data={rows}
      columns={columns}
      getRowId={(b) => b.id}
      defaultDensity="dense"
      pageSize={25}
      toolbar={
        <FilterBar
          filters={[
            { type: 'search', id: 'q', placeholder: 'Title, author or ISBN' },
            { type: 'select', id: 'category', label: 'Category', options: categories.map((c) => ({ value: c, label: c })) },
          ]}
          values={filters}
          onChange={setFilters}
        />
      }
      emptyState={<EmptyState compact module="ops" title={q.trim() ? `No books match "${String(filters.q).trim()}"` : 'No books match these filters'} description="Try another title or author." action={{ label: 'Clear filters', onClick: () => setFilters({}) }} />}
    />
  )
}

/** Issue: find the student by admission number, pick a book, due in 14 days. Return: the fine is ₹2 for each day late. */
export function DeskTab() {
  const navigate = useNavigate()
  const issueBook = useDataStore((s) => s.issueBook)
  const returnBook = useDataStore((s) => s.returnBook)
  const [studentNo, setStudentNo] = useState('')
  const [bookId, setBookId] = useState('')
  const [due, setDue] = useState(plusDays(TODAY_ISO, LOAN_DAYS))
  const [search, setSearch] = useState('')
  const [returning, setReturning] = useState<LibraryLoan | null>(null)

  const student = findStudentByAdmissionNo(studentNo)
  const available = getLibraryBooks().filter((b) => b.available > 0)
  const theirLoans = student ? getActiveLoans().filter((l) => l.borrowerKind === 'student' && l.borrowerId === student.id) : []
  const theirFines = theirLoans.reduce((s, l) => s + loanFine(l), 0)
  const q = search.toLowerCase()
  const loans = getActiveLoans().filter((l) => !q || `${getLibraryBook(l.bookId)?.title} ${getLoanBorrower(l).name}`.toLowerCase().includes(q))

  function issue() {
    if (!student || !bookId || due < TODAY_ISO) return
    const book = getLibraryBook(bookId)
    issueBook({ bookId, borrowerKind: 'student', borrowerId: student.id, issuedOn: TODAY_ISO, dueDate: due })
    toast.success('Book issued', { description: `${book?.title} to ${fullName(student)} · due ${day(due)}` })
    setBookId('')
  }

  const columns: Column<LibraryLoan>[] = [
    { id: 'book', header: 'Book', accessor: (l) => getLibraryBook(l.bookId)?.title, sortable: true, hideable: false, cell: (l) => <span className="font-medium text-ink">{getLibraryBook(l.bookId)?.title}</span> },
    {
      id: 'borrower',
      header: 'Borrower',
      accessor: (l) => getLoanBorrower(l).name,
      sortable: true,
      cell: (l) => {
        const b = getLoanBorrower(l)
        return (
          <button type="button" onClick={() => navigate(b.to)} className="cursor-pointer rounded-sm text-left hover:underline">
            <span className="block text-ink">{b.name}</span>
            <span className="block text-xs text-ink3">{b.detail}</span>
          </button>
        )
      },
    },
    {
      id: 'due',
      header: 'Due',
      accessor: (l) => l.dueDate,
      sortable: true,
      cell: (l) => (
        <span className="flex flex-col items-start gap-0.5">
          <span className="whitespace-nowrap">{day(l.dueDate)}</span>
          {loanOverdueDays(l) > 0 && (
            <StatusPill variant="bad" size="sm">
              {loanOverdueDays(l)} days late
            </StatusPill>
          )}
        </span>
      ),
    },
    { id: 'fine', header: 'Fine', align: 'right', accessor: (l) => loanFine(l), sortable: true, cell: (l) => (loanFine(l) ? <MoneyText amount={loanFine(l)} /> : <span className="text-ink3">—</span>) },
    {
      id: 'action',
      header: '',
      align: 'right',
      hideable: false,
      cell: (l) => (
        <Button size="sm" variant="outline" onClick={() => setReturning(l)}>
          <Undo2 />
          Return
        </Button>
      ),
    },
  ]

  const returningFine = returning ? loanFine(returning) : 0

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <SectionCard title="Issue a book">
        <div className="flex flex-col gap-4 p-5">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="lib-student" className="text-ink2">
              Student ID
            </Label>
            <Input id="lib-student" autoComplete="off" placeholder="Admission no., e.g. APS-2017-0412" value={studentNo} onChange={(e) => setStudentNo(e.target.value)} />
            {studentNo.trim().length >= 6 && !student && <p className="text-xs font-medium text-bad">No student has that admission number.</p>}
          </div>
          {student && (
            <div className="flex items-center gap-3 rounded-control border border-line bg-paper2 p-3" data-testid="library-student-card">
              <Avatar name={fullName(student)} size="lg" />
              <div className="min-w-0">
                <p className="text-sm font-bold text-ink">{fullName(student)}</p>
                <p className="text-xs text-ink3">
                  {sectionLabel(student.sectionId)} · Roll {student.rollNo} · {student.admissionNo}
                </p>
                <p className="text-xs text-ink2">
                  {theirLoans.length} on loan{theirFines ? ` · ${formatINR(theirFines)} in fines` : ''}
                </p>
              </div>
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="lib-book" className="text-ink2">
              Book
            </Label>
            <Select value={bookId} onValueChange={setBookId} disabled={!student}>
              <SelectTrigger id="lib-book" className="w-full bg-paper">
                <SelectValue placeholder="Pick a book on the shelf" />
              </SelectTrigger>
              <SelectContent>
                {available.map((b) => (
                  <SelectItem key={b.id} value={b.id}>
                    {b.title} · {b.available} on the shelf
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="lib-due" className="text-ink2">
              Due date
            </Label>
            <Input id="lib-due" type="date" min={TODAY_ISO} value={due} onChange={(e) => setDue(e.target.value)} className="w-48" />
            <p className="text-xs text-ink3">
              {LOAN_DAYS} days from today. Late returns cost {formatINR(FINE_PER_DAY)} a day.
            </p>
          </div>
          <Button onClick={issue} disabled={!student || !bookId}>
            <BookPlus />
            Issue book
          </Button>
        </div>
      </SectionCard>

      <section aria-labelledby="loans-title" className="flex flex-col gap-2">
        <h2 id="loans-title" className="text-base font-bold text-ink">
          Books out · return
        </h2>
        <DataTable
          label="Books on loan"
          data={loans}
          columns={columns}
          getRowId={(l) => l.id}
          defaultDensity="dense"
          pageSize={10}
          toolbar={
            <div className="relative w-64 max-w-full">
              <Input aria-label="Search loans" placeholder="Book or borrower" value={search} onChange={(e) => setSearch(e.target.value)} className="bg-paper" />
            </div>
          }
        />
      </section>

      <Dialog
        open={Boolean(returning)}
        onOpenChange={(o) => !o && setReturning(null)}
        size="sm"
        title={returning ? `Return “${getLibraryBook(returning.bookId)?.title}”?` : 'Return book?'}
        description={returning ? `${getLoanBorrower(returning).name} · due ${day(returning.dueDate)}` : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setReturning(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (!returning) return
                const fine = returnBook(returning.id)
                toast.success('Book returned', { description: `${getLoanBorrower(returning).name} · ${fine ? `fine ${formatINR(fine)} collected` : 'no fine'}` })
                setReturning(null)
              }}
            >
              Return book
            </Button>
          </>
        }
      >
        {returning && (
          <p className="text-sm text-ink2" data-testid="library-fine">
            {returningFine ? (
              <>
                {fineWorking(returning)} = <span className="font-bold text-ink">{formatINR(returningFine)}</span>. Collect the fine at the desk.
              </>
            ) : (
              'Returned on time. No fine.'
            )}
          </p>
        )}
      </Dialog>
    </div>
  )
}

/** Overdue books with the fine so far (₹2 a day), and reminders to the borrowers. */
export function OverdueTab() {
  const navigate = useNavigate()
  const sendLibraryReminders = useDataStore((s) => s.sendLibraryReminders)
  const rows = getOverdueLoans()
  const total = rows.reduce((s, l) => s + loanFine(l), 0)

  const columns: Column<LibraryLoan>[] = [
    {
      id: 'borrower',
      header: 'Borrower',
      accessor: (l) => getLoanBorrower(l).name,
      sortable: true,
      hideable: false,
      cell: (l) => {
        const b = getLoanBorrower(l)
        return (
          <button type="button" onClick={() => navigate(b.to)} className="cursor-pointer rounded-sm text-left hover:underline">
            <span className="block font-semibold text-ink">{b.name}</span>
            <span className="block text-xs text-ink3">{b.detail}</span>
          </button>
        )
      },
    },
    { id: 'book', header: 'Book', accessor: (l) => getLibraryBook(l.bookId)?.title, sortable: true },
    { id: 'issued', header: 'Issued', accessor: (l) => l.issuedOn, sortable: true, cell: (l) => <span className="whitespace-nowrap">{day(l.issuedOn)}</span> },
    { id: 'due', header: 'Due', accessor: (l) => l.dueDate, sortable: true, cell: (l) => <span className="whitespace-nowrap">{day(l.dueDate)}</span> },
    {
      id: 'days',
      header: 'Days late',
      align: 'right',
      accessor: (l) => loanOverdueDays(l),
      sortable: true,
      cell: (l) => (
        <StatusPill variant="bad" size="sm">
          {loanOverdueDays(l)} days
        </StatusPill>
      ),
    },
    {
      id: 'fine',
      header: 'Fine',
      align: 'right',
      accessor: (l) => loanFine(l),
      sortable: true,
      cell: (l) => (
        <span className="flex flex-col items-end" data-testid={`fine-${l.id}`}>
          <MoneyText amount={loanFine(l)} />
          <span className="text-xs text-ink3">{fineWorking(l)}</span>
        </span>
      ),
    },
    { id: 'reminder', header: 'Last reminder', accessor: (l) => l.reminderSentOn ?? '', cell: (l) => (l.reminderSentOn ? day(l.reminderSentOn) : <span className="text-ink3">Never</span>) },
  ]

  return (
    <DataTable
      label="Overdue books"
      data={rows}
      columns={columns}
      getRowId={(l) => l.id}
      selectable
      bulkActions={[
        {
          label: 'Send reminders',
          icon: Send,
          onClick: (selected) => {
            sendLibraryReminders(selected.map((l) => l.id))
            toast.success('Reminders sent', { description: `${selected.length} ${selected.length === 1 ? 'borrower' : 'borrowers'} · WhatsApp to parents, email to staff` })
          },
        },
      ]}
      initialSort={{ id: 'days', dir: 'desc' }}
      footerRow={{ borrower: `${rows.length} overdue`, fine: <MoneyText amount={total} className="font-extrabold" /> }}
      toolbar={<p className="pt-2 text-sm text-ink3">Fines grow by {formatINR(FINE_PER_DAY)} a day until the book comes back. Select borrowers to remind them.</p>}
      emptyState={<EmptyState compact module="ops" title="Nothing overdue" description="Every book on loan is inside its due date." />}
    />
  )
}
