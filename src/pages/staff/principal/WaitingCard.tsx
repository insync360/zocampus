import { Check, X } from 'lucide-react'
import type { ModuleKey } from '@/lib/design'
import { formatDate, formatDateTime, formatINR, parseISODate } from '@/lib/format'
import { getExamsForSection, getLeaveBalance, getStaff, sectionLabel, subjectShort, TODAY_ISO, type PrincipalQueueItem } from '@/mock'
import { useDataStore } from '@/store'
import { Avatar, ModuleChip, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { dateRange, daysText, leaveDays } from '../me/leave'

interface CardView {
  who: string
  module: ModuleKey
  chip: string
  headline: string
  detail?: string
  meta: string
  approveLabel: string
  rejectLabel: string
  onApprove: () => void
  onReject: () => void
}

/** One request in the principal's "Waiting for you", with Approve / Reject that update the store and toast. */
export function WaitingCard({ item, principalId }: { item: PrincipalQueueItem; principalId: string }) {
  const setLeaveStatus = useDataStore((s) => s.setLeaveStatus)
  const setClaimStatus = useDataStore((s) => s.setClaimStatus)
  const decideMarks = useDataStore((s) => s.decideMarkSubmission)
  const setExamStatus = useDataStore((s) => s.setExamStatus)
  const publishExam = useDataStore((s) => s.publishExam)
  const view = describe(item)

  return (
    <li className="rounded-card border border-line p-4" data-queue-id={item.id}>
      <div className="flex items-start gap-3">
        <Avatar name={view.who} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-semibold text-ink">{view.who}</p>
            <ModuleChip module={view.module} label={view.chip} icon={false} />
          </div>
          <p className="mt-1 text-sm text-ink">{view.headline}</p>
          {view.detail && <p className="text-sm text-ink2">{view.detail}</p>}
          <p className="mt-1 text-xs text-ink3">{view.meta}</p>
        </div>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={view.onReject}>
          <X />
          {view.rejectLabel}
        </Button>
        <Button size="sm" onClick={view.onApprove}>
          <Check />
          {view.approveLabel}
        </Button>
      </div>
    </li>
  )

  function describe(i: PrincipalQueueItem): CardView {
    switch (i.kind) {
      case 'leave': {
        const l = i.leave
        const person = getStaff(l.staffId)
        const who = person?.name ?? l.staffId
        const range = dateRange(l.from, l.to)
        const left = getLeaveBalance(l.staffId).find((b) => b.type === l.type)?.left
        return {
          who,
          module: 'hr',
          chip: `${l.type} leave`,
          headline: `${range} · ${daysText(leaveDays(l))}`,
          detail: l.reason,
          meta: [person?.designation, `applied ${formatDate(parseISODate(l.appliedOn))}`, left != null && `${left} ${l.type} left`].filter(Boolean).join(' · '),
          approveLabel: 'Approve',
          rejectLabel: 'Reject',
          onApprove: () => {
            setLeaveStatus(l.id, 'approved')
            toast.success('Leave approved', { description: `${who} · ${l.type} · ${range}` })
          },
          onReject: () => {
            setLeaveStatus(l.id, 'rejected')
            toast.info('Leave rejected', { description: `${who} · ${l.type} · ${range}` })
          },
        }
      }
      case 'claim': {
        const c = i.claim
        const who = getStaff(c.staffId)?.name ?? c.staffId
        return {
          who,
          module: 'fin',
          chip: 'Claim',
          headline: `${formatINR(c.amount)} · ${c.type} · ${c.id}`,
          detail: c.description,
          meta: `${c.receiptName ? `Receipt ${c.receiptName}` : 'No receipt'} · submitted ${formatDate(parseISODate(c.submittedOn))}`,
          approveLabel: 'Approve',
          rejectLabel: 'Reject',
          onApprove: () => {
            setClaimStatus(c.id, 'approved')
            toast.success('Claim approved', { description: `${who} · ${formatINR(c.amount)} · paid with the next salary` })
          },
          onReject: () => {
            setClaimStatus(c.id, 'rejected')
            toast.info('Claim rejected', { description: `${who} · ${c.id}` })
          },
        }
      }
      case 'marks': {
        const m = i.submission
        const who = getStaff(m.by)?.name ?? m.by
        const exam = getExamsForSection(m.sectionId).find((e) => e.id === m.examId)
        const what = `${exam?.name ?? 'Exam'} · ${sectionLabel(m.sectionId)} ${subjectShort(m.subjectId)}`
        return {
          who,
          module: 'aca',
          chip: 'Marks',
          headline: what,
          detail: 'Sent for moderation',
          meta: `Submitted ${formatDateTime(m.at, TODAY_ISO)}`,
          approveLabel: 'Approve',
          rejectLabel: 'Send back',
          onApprove: () => {
            decideMarks({ examId: m.examId, sectionId: m.sectionId, subjectId: m.subjectId, decision: 'approved', by: principalId })
            toast.success('Marks approved', { description: what })
          },
          onReject: () => {
            decideMarks({ examId: m.examId, sectionId: m.sectionId, subjectId: m.subjectId, decision: 'returned', by: principalId })
            toast.info('Marks sent back', { description: `${who} can edit ${what} again` })
          },
        }
      }
      case 'exam':
        return {
          who: 'Exam cell',
          module: 'aca',
          chip: 'Publish',
          headline: i.title,
          detail: i.detail,
          meta: 'All marks are in and moderated',
          approveLabel: 'Publish',
          rejectLabel: 'Send back',
          onApprove: () => {
            // Same action as the exam cell's Publish results: dated today, report cards, and the audit log.
            publishExam(i.examId)
            toast.success('Marks published', { description: `${i.title.replace(': publish marks', '')} · parents can see the results` })
          },
          onReject: () => {
            setExamStatus(i.examId, 'marks_entry')
            toast.info('Sent back to teachers', { description: i.title.replace(': publish marks', '') })
          },
        }
    }
  }
}
