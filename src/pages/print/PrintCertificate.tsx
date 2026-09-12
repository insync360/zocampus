import { useParams } from 'react-router-dom'
import { useT } from '@/i18n'
import { formatDateLong, parseISODate } from '@/lib/format'
import { CERTIFICATE_TYPES, fullName, getStaff, getStudent, sectionLabel } from '@/mock'
import { useDataStore } from '@/store'
import { certificateText } from '@/pages/admin/students/CertificateDialogs'
import { NothingToPrint, PrintFooter, PrintPage, SchoolHeader, SignatureLine } from './printUi'

/**
 * /print/certificate/:id — a bonafide, study, conduct or transfer certificate the office issued, with its serial.
 * The transfer certificate adds the standard fields (admission, class studied, leaving, reason, conduct).
 * An official document, so the wording stays English.
 */
export default function PrintCertificate() {
  const { id = '' } = useParams()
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
