import { useState } from 'react'
import { Search, X } from 'lucide-react'
import { fullName, getStudent, searchAll, sectionLabel } from '@/mock'
import { Avatar } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

interface StudentPickerProps {
  value?: string
  onChange: (studentId?: string) => void
  id?: string
  /** Extra line under the chosen student's name. */
  detail?: string
}

/** Find a student by name or admission number; once chosen, shows a small card with "Change". */
export function StudentPicker({ value, onChange, id = 'student-picker', detail }: StudentPickerProps) {
  const [query, setQuery] = useState('')
  const student = value ? getStudent(value) : undefined
  const results = query.trim().length >= 2 ? searchAll(query).students : []

  if (student) {
    return (
      <div className="flex items-center gap-3 rounded-control border border-line bg-paper2 p-3">
        <Avatar name={fullName(student)} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-ink">{fullName(student)}</p>
          <p className="text-xs text-ink3">
            {sectionLabel(student.sectionId)} · Roll {student.rollNo} · {student.admissionNo}
          </p>
          {detail && <p className="text-xs text-ink2">{detail}</p>}
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            onChange(undefined)
            setQuery('')
          }}
        >
          <X />
          Change
        </Button>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink3" aria-hidden />
        <Input id={id} autoComplete="off" placeholder="Name or admission no." value={query} onChange={(e) => setQuery(e.target.value)} className="bg-paper pl-9" />
      </div>
      {results.length > 0 && (
        <ul className="rounded-control border border-line bg-paper p-1" aria-label="Matching students">
          {results.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onChange(r.id)} className="flex w-full cursor-pointer items-center gap-2.5 rounded-control px-2 py-1.5 text-left hover:bg-paper2">
                <Avatar name={r.title} size="sm" />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-ink">{r.title}</span>
                  <span className="block truncate text-xs text-ink3">{r.subtitle}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {query.trim().length >= 2 && results.length === 0 && <p className="text-xs text-ink3">No students match “{query.trim()}”.</p>}
    </div>
  )
}
