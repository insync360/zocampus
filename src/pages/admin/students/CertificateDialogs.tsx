import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Download, Printer } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDateLong, formatINR, parseISODate } from '@/lib/format'
import {
  CERTIFICATE_TYPES,
  fullName,
  getFeeAccount,
  getGuardiansOf,
  getStaff,
  nextCertificateSerial,
  school,
  sectionLabel,
  TODAY,
  type CertificateType,
  type IssuedCertificate,
  type Student,
} from '@/mock'
import { useDataStore } from '@/store'
import { Dialog, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { useStaffName } from './studentsUi'

/** The certificate wording for a student, from school and student data. */
export function certificateText(type: CertificateType, s: Student): string[] {
  const guardian = getGuardiansOf(s.id).find((g) => g.relation === 'father') ?? getGuardiansOf(s.id)[0]
  const child = s.gender === 'F' ? 'daughter' : 'son'
  const they = s.gender === 'F' ? 'She' : 'He'
  const their = s.gender === 'F' ? 'her' : 'his'
  const name = fullName(s)
  const of = guardian ? `, ${child} of ${guardian.name},` : ''
  const cls = `Class ${sectionLabel(s.sectionId)}`
  const dob = formatDateLong(parseISODate(s.dob)).split(', ')[1]
  const joined = s.admissionNo.split('-')[1]
  switch (type) {
    case 'bonafide':
      return [
        `This is to certify that ${name}${of} is a bonafide student of ${school.name}, studying in ${cls} in the academic year ${school.academicYear}.`,
        `${their[0].toUpperCase()}${their.slice(1)} admission number is ${s.admissionNo} and ${their} date of birth, as per school records, is ${dob}.`,
        'This certificate is issued at the request of the parent.',
      ]
    case 'study':
      return [
        `This is to certify that ${name}${of} has studied at ${school.name}, ${school.address}, from ${joined} to date.`,
        `${they} is at present studying in ${cls} (${school.board}) in the academic year ${school.academicYear}. Admission number ${s.admissionNo}.`,
      ]
    case 'conduct':
      return [
        `This is to certify that ${name}${of} a student of ${cls}, admission number ${s.admissionNo}, has been known to the school since ${joined}.`,
        `${their[0].toUpperCase()}${their.slice(1)} conduct and character during this period have been good.`,
      ]
    case 'transfer':
      return [
        `This is to certify that ${name}${of} was a student of ${school.name} and studied in ${cls} in the academic year ${school.academicYear}.`,
        `Date of birth as per the admission register: ${dob}. Admission number ${s.admissionNo}. Board: ${school.board}.`,
        `${they} is leaving at the request of the parent. Conduct: good.`,
      ]
  }
}

interface PreviewProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  student: Student
  type: CertificateType
}

/** Preview of one certificate with its serial number. Print or Download PDF issues it. */
export function CertificatePreviewDialog({ open, onOpenChange, student, type }: PreviewProps) {
  const issueCertificate = useDataStore((s) => s.issueCertificate)
  const by = useStaffName()
  const navigate = useNavigate()
  const [issued, setIssued] = useState<IssuedCertificate | null>(null)
  useEffect(() => {
    if (open) setIssued(null)
  }, [open, type])

  const meta = CERTIFICATE_TYPES[type]
  const serial = issued?.serial ?? nextCertificateSerial(type)
  const principal = getStaff('stf-meera')
  const due = getFeeAccount(student.id)?.due ?? 0

  function download() {
    const cert = issued ?? issueCertificate(student.id, type, by)
    setIssued(cert)
    toast.success('Certificate downloaded', { description: `${cert.serial.split('/').join('-')}.pdf` })
  }
  function print() {
    const cert = issued ?? issueCertificate(student.id, type, by)
    onOpenChange(false)
    navigate(`/print/certificate/${cert.id}`)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={meta.label}
      description={`${fullName(student)} · ${sectionLabel(student.sectionId)} · ${student.admissionNo}`}
      footer={
        <>
          <Button variant="outline" onClick={download}>
            <Download />
            Download PDF
          </Button>
          <Button onClick={print}>
            <Printer />
            Print
          </Button>
        </>
      }
    >
      {type === 'transfer' && due > 0 && (
        <p className="mb-3 flex items-center gap-2 text-sm text-ink2">
          <StatusPill variant="warn" size="sm">
            Fees due
          </StatusPill>
          {formatINR(due)} is still due. Collect it before handing over the TC.
        </p>
      )}
      <article className="rounded-card border border-line bg-paper px-8 py-7 font-serif text-ink shadow-sm" aria-label="Certificate preview">
        <header className="border-b border-line pb-4 text-center">
          <p className="font-sans text-lg font-extrabold tracking-tight">{school.name}</p>
          <p className="font-sans text-xs text-ink3">
            {school.address} · Affiliated to {school.board}
          </p>
          <p className="mt-3 font-sans text-sm font-bold tracking-widest text-ink2 uppercase">{meta.label}</p>
        </header>
        <div className="mt-3 flex justify-between font-sans text-xs text-ink3">
          <span className={cn(!issued && 'italic')}>
            Serial {serial}
            {!issued && ' (on issue)'}
          </span>
          <span>{formatDateLong(TODAY)}</span>
        </div>
        <div className="mt-5 flex flex-col gap-3 text-[15px] leading-relaxed">
          {certificateText(type, student).map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
        <footer className="mt-10 flex justify-between font-sans text-xs text-ink2">
          <span>School seal</span>
          <span className="text-right">
            <span className="block font-semibold text-ink">{principal?.name}</span>
            Principal
          </span>
        </footer>
      </article>
    </Dialog>
  )
}

/** Bulk: generate one certificate type for every selected student. */
export function BulkCertificatesDialog({ open, onOpenChange, students }: { open: boolean; onOpenChange: (open: boolean) => void; students: Student[] }) {
  const issueCertificate = useDataStore((s) => s.issueCertificate)
  const by = useStaffName()
  const [type, setType] = useState<CertificateType>('bonafide')
  useEffect(() => {
    if (open) setType('bonafide')
  }, [open])

  function generate() {
    const issued = students.map((s) => issueCertificate(s.id, type, by))
    onOpenChange(false)
    toast.success(`${issued.length} ${CERTIFICATE_TYPES[type].short.toLowerCase()} ${issued.length === 1 ? 'certificate' : 'certificates'} generated`, {
      description: `${issued[0]?.serial}${issued.length > 1 ? ` to ${issued[issued.length - 1].serial}` : ''}`,
    })
  }

  const types: CertificateType[] = ['bonafide', 'study', 'conduct']
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Generate certificates"
      description={`For ${students.length} selected ${students.length === 1 ? 'student' : 'students'}. Transfer certificates are issued one at a time from the profile.`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={generate}>
            Generate {students.length} {students.length === 1 ? 'certificate' : 'certificates'}
          </Button>
        </>
      }
    >
      <div role="radiogroup" aria-label="Certificate type" className="flex flex-col gap-2">
        {types.map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={type === t}
            onClick={() => setType(t)}
            className={cn(
              'flex cursor-pointer items-center justify-between rounded-control border px-4 py-3 text-left text-sm font-semibold',
              type === t ? 'border-role bg-role-tint text-role' : 'border-line text-ink hover:bg-paper2',
            )}
          >
            {CERTIFICATE_TYPES[t].label}
            <span className="text-xs font-normal text-ink3">Next {nextCertificateSerial(t)}</span>
          </button>
        ))}
      </div>
    </Dialog>
  )
}
