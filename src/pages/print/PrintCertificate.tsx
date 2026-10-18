import { useEffect } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import type { ApiCertificate } from '@shared/student-lifecycle'
import { useT } from '@/i18n'
import { formatDateLong, parseISODate } from '@/lib/format'
import { CERTIFICATE_TYPES, fullName, getStaff, getStudent, sectionLabel } from '@/mock'
import { useDataStore } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { useDataSource } from '@/data/source'
import { useCertificateLoader } from '@/data/lifecycle/loaders'
import { attendanceLine, duesLine } from '@/data/lifecycle/read'
import { certificateText } from '@/pages/admin/students/CertificateDialogs'
import { NothingToPrint, PrintFooter, PrintPage, SchoolHeader, SignatureLine } from './printUi'

/**
 * /print/certificate/:id — a bonafide, study, conduct or transfer certificate the office issued, with its serial.
 * The transfer certificate adds the standard fields (admission, class studied, leaving, reason, conduct).
 * An official document, so the wording stays English.
 */
export default function PrintCertificate() {
  const { id = '' } = useParams()
  // Prompt 34: signed in, the certificate is the API's, printed from what was frozen when it was issued.
  const fromApi = useDataSource() === 'api'
  return fromApi ? <IssuedCertificate id={id} /> : <MockCertificate id={id} />
}

const longDate = (iso: string) => formatDateLong(parseISODate(iso)).split(', ')[1] ?? iso
const GENDER = { M: 'Male', F: 'Female', O: 'Other' } as const

/** The API's certificate: loaded by its id, then printed. Nothing here reads the live student. */
function IssuedCertificate({ id }: { id: string }) {
  const { loader, certificate } = useCertificateLoader(id)
  return (
    <LoadGate loader={loader}>
      {certificate ? (
        <TransferCertificateSheet certificate={certificate} />
      ) : (
        <NothingToPrint description="This certificate isn't on School OS, or your role can't open it. Open the student's profile and print it from there." />
      )}
    </LoadGate>
  )
}

/**
 * A transfer certificate as issued (Prompt 34). Every line comes from the certificate's frozen `data` (the school's
 * letterhead as it was, the student's details, the class, dates, fees, conduct), so a reprint is the same document
 * whatever has changed since. `?print=1` opens the browser's print dialog once it is on the page.
 */
function TransferCertificateSheet({ certificate }: { certificate: ApiCertificate }) {
  const { data } = certificate
  const [params] = useSearchParams()
  const autoPrint = params.get('print') === '1'
  useEffect(() => {
    if (!autoPrint) return
    const timer = window.setTimeout(() => window.print(), 400)
    return () => window.clearTimeout(timer)
  }, [autoPrint])

  const { school, student } = data
  const place = [school.address, school.city, school.state].filter(Boolean).join(', ')
  const attendance = attendanceLine(data)
  const optional = (label: string, value: string | null | undefined): [string, string][] => (value ? [[label, value]] : [])
  const fields: [string, string][] = [
    ['Name of the student', student.name],
    ['Admission number', student.admissionNo],
    ['Date of birth', longDate(student.dob)],
    ['Gender', GENDER[student.gender] ?? student.gender],
    ...optional('APAAR ID', student.apaarId),
    ...optional("Father's name", student.fatherName),
    ...optional("Mother's name", student.motherName),
    ...optional("Guardian's name", student.guardianName),
    ['Date of admission', data.admittedOn ? longDate(data.admittedOn) : 'Not on record'],
    ...optional('Class at admission', data.admittedClass ? `Class ${data.admittedClass}` : null),
    ['Class last studied', data.lastClass ? `Class ${data.lastClass}${data.lastYear ? ` (${data.lastYear})` : ''}` : 'Not on record'],
    ['Date of leaving', longDate(data.leftOn)],
    ['Reason for leaving', data.reason],
    ...optional('Result', data.result),
    ...optional('Attendance in the last year', attendance),
    ['Fees', duesLine(data)],
    ['Conduct and character', data.conduct],
    ...optional('Remarks', data.remarks),
  ]

  return (
    <PrintPage docTitle={`Transfer certificate · ${certificate.certificateNo}`} title={`Transfer certificate · ${student.name}`}>
      <div className="font-serif text-ink">
        <header className="border-b-2 border-ink pb-3 text-center font-sans text-[11.5px]">
          <p className="text-lg font-extrabold tracking-wide uppercase">{school.name}</p>
          {place && <p className="text-ink2">{place}</p>}
          {school.board && <p className="text-ink3">Affiliated to {school.board}</p>}
        </header>

        <p className="mt-6 text-center font-sans text-sm font-bold tracking-[0.2em] uppercase">Transfer certificate</p>

        <div className="mt-4 flex justify-between font-sans text-[11px] text-ink2">
          <span>
            Certificate no. <span className="font-bold text-ink tabular-nums">{certificate.certificateNo}</span>
          </span>
          <span>
            Date of issue <span className="font-bold text-ink">{longDate(certificate.issuedOn)}</span>
          </span>
        </div>

        <p className="mt-6 text-[15px] leading-[1.9]">
          This is to certify that {student.name}, admission number {student.admissionNo}, was a student of {school.name}
          {data.lastClass ? ` and last studied in Class ${data.lastClass}` : ''}
          {data.lastYear ? ` in the academic year ${data.lastYear}` : ''}. The particulars below are as per the school's records on the date of issue.
        </p>

        <table className="mt-6 w-full border-collapse font-sans text-[11.5px]">
          <caption className="sr-only">Transfer certificate details for {student.name}</caption>
          <tbody>
            {fields.map(([k, v]) => (
              <tr key={k}>
                <th scope="row" className="w-64 border border-ink/25 px-3 py-1.5 text-left font-semibold text-ink2">
                  {k}
                </th>
                <td className="border border-ink/25 px-3 py-1.5 font-semibold">{v}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="mt-16 flex items-end justify-between gap-6 font-sans text-[11px]">
          <SignatureLine role="Prepared by" name={certificate.issuedByName} className="w-44" />
          <span className="pb-6 text-ink3">School seal</span>
          <SignatureLine role="Principal" className="w-44" />
        </div>
        <div className="font-sans">
          <PrintFooter note={`Transfer certificate ${certificate.certificateNo}`} />
        </div>
      </div>
    </PrintPage>
  )
}

/** The mock's certificates (a dev-switcher session), as before. */
function MockCertificate({ id }: { id: string }) {
  const t = useT('print')
  const certificate = useDataStore((s) => s.certificatesIssued.find((c) => c.id === id))
  const student = certificate ? getStudent(certificate.studentId) : undefined

  if (!certificate || !student) return <NothingToPrint description={t('missing.certificate')} />

  const meta = CERTIFICATE_TYPES[certificate.type]
  const principal = getStaff('stf-meera')
  // The transfer certificate's standard fields. Admission year comes from the admission number (APS-2017-0412).
  const tcFields: [string, string][] = [
    ['Admission number', student.admissionNo],
    ['Date of admission', `June ${student.admissionNo.split('-')[1]}`],
    ['Class in which studied', `Class ${sectionLabel(student.sectionId)}`],
    ['Date of birth', formatDateLong(parseISODate(student.dob))],
    ['Date of leaving', formatDateLong(parseISODate(certificate.issuedOn))],
    ['Reason for leaving', 'At the request of the parent'],
    ['Conduct and character', 'Good'],
  ]

  return (
    <PrintPage docTitle={`${meta.label} · ${certificate.serial}`} title={`${meta.label} · ${fullName(student)}`}>
      <div className="font-serif text-ink">
        <div className="font-sans text-[11.5px]">
          <SchoolHeader document={meta.label} meta={certificate.serial} />
        </div>

        <p className="mt-6 text-center font-sans text-sm font-bold tracking-[0.2em] uppercase">{meta.label}</p>

        <div className="mt-4 flex justify-between font-sans text-[11px] text-ink3">
          <span>Serial {certificate.serial}</span>
          <span>{formatDateLong(parseISODate(certificate.issuedOn))}</span>
        </div>

        <div className="mt-6 flex flex-col gap-4 text-[15px] leading-[1.9]">
          {certificateText(certificate.type, student).map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>

        {certificate.type === 'transfer' && (
          <table className="mt-6 w-full border-collapse font-sans text-[11.5px]">
            <caption className="sr-only">Transfer certificate details for {fullName(student)}</caption>
            <tbody>
              {tcFields.map(([k, v]) => (
                <tr key={k}>
                  <th scope="row" className="w-64 border border-ink/25 px-3 py-1.5 text-left font-semibold text-ink2">
                    {k}
                  </th>
                  <td className="border border-ink/25 px-3 py-1.5 font-semibold">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="mt-16 flex items-end justify-between font-sans text-[11px]">
          <span className="text-ink3">School seal</span>
          <SignatureLine role="Principal" name={principal?.name} className="w-56" />
        </div>
        <div className="font-sans">
          <PrintFooter />
        </div>
      </div>
    </PrintPage>
  )
}
