import { Check, X } from 'lucide-react'
import type { ModuleKey } from '@/lib/design'
import { formatDate, formatDateTime, parseISODate } from '@/lib/format'
import { getAllExams, getExamsForSection, getLeaveBalance, getStaff, sectionLabel, subjectShort, TODAY_ISO, type PrincipalQueueItem, type ReimbursementClaim } from '@/mock'
import { useState } from 'react'
import { useDataStore } from '@/store'
import { useHrActions } from '@/data/hr/actions'
import { formatClaimAmount } from '@/data/hr/read'
import { actionErrorMessage } from '@/data/people/actions'
import { useT, type Key } from '@/i18n'
import { Avatar, ModuleChip, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { dateRange, leaveDays } from '../me/leave'
import { daysLabel } from './labels'

const CLAIM_TYPE: Record<ReimbursementClaim['type'], Key<'principal'>> = { Travel: 'claimType.Travel', Other: 'claimType.Other' }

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
  const t = useT('principal')
  const tc = useT('common')
  const { setLeaveStatus, setClaimStatus } = useHrActions()
  const [busy, setBusy] = useState(false)
  /** Runs a leave or claim decision, then says so; a refusal (their own request, one already decided) shows why. */
  async function decide(run: () => Promise<void>, done: () => void) {
    setBusy(true)
    try {
      await run()
      done()
    } catch (error) {
      toast.error(t('waiting.notSaved'), { description: actionErrorMessage(error) })
    } finally {
      setBusy(false)
    }
  }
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
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={view.onReject}>
          <X />
          {view.rejectLabel}
        </Button>
        <Button size="sm" disabled={busy} onClick={view.onApprove}>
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
          chip: t('waiting.leave.chip', { type: l.type }),
          headline: `${range} · ${daysLabel(leaveDays(l), tc)}`,
          detail: l.reason,
          meta: [person?.designation, t('waiting.applied', { date: formatDate(parseISODate(l.appliedOn)) }), left != null && t('waiting.left', { count: left, type: l.type })]
            .filter(Boolean)
            .join(' · '),
          approveLabel: tc('approve'),
          rejectLabel: tc('reject'),
          onApprove: () =>
            void decide(
              () => setLeaveStatus(l.id, 'approved'),
              () => toast.success(t('waiting.leaveApproved'), { description: `${who} · ${l.type} · ${range}` }),
            ),
          onReject: () =>
            void decide(
              () => setLeaveStatus(l.id, 'rejected'),
              () => toast.info(t('waiting.leaveRejected'), { description: `${who} · ${l.type} · ${range}` }),
            ),
        }
      }
      case 'claim': {
        const c = i.claim
        const who = getStaff(c.staffId)?.name ?? c.staffId
        const receipt = c.receiptName ? t('waiting.claim.receipt', { name: c.receiptName }) : t('waiting.claim.noReceipt')
        return {
          who,
          module: 'fin',
          chip: t('waiting.claim.chip'),
          headline: `${formatClaimAmount(c.amount)} · ${t(CLAIM_TYPE[c.type])} · ${c.id}`,
          detail: c.description,
          meta: `${receipt} · ${t('waiting.claim.submitted', { date: formatDate(parseISODate(c.submittedOn)) })}`,
          approveLabel: tc('approve'),
          rejectLabel: tc('reject'),
          onApprove: () =>
            void decide(
              () => setClaimStatus(c.id, 'approved'),
              () => toast.success(t('waiting.claimApproved'), { description: t('waiting.claimApprovedDesc', { who, amount: formatClaimAmount(c.amount) }) }),
            ),
          onReject: () =>
            void decide(
              () => setClaimStatus(c.id, 'rejected'),
              () => toast.info(t('waiting.claimRejected'), { description: `${who} · ${c.id}` }),
            ),
        }
      }
      case 'marks': {
        const m = i.submission
        const who = getStaff(m.by)?.name ?? m.by
        const exam = getExamsForSection(m.sectionId).find((e) => e.id === m.examId)
        const what = `${exam?.name ?? t('waiting.exam')} · ${sectionLabel(m.sectionId)} ${subjectShort(m.subjectId)}`
        return {
          who,
          module: 'aca',
          chip: tc('marks'),
          headline: what,
          detail: t('waiting.marks.detail'),
          meta: t('waiting.marks.submitted', { when: formatDateTime(m.at, TODAY_ISO) }),
          approveLabel: tc('approve'),
          rejectLabel: t('waiting.sendBack'),
          onApprove: () => {
            decideMarks({ examId: m.examId, sectionId: m.sectionId, subjectId: m.subjectId, decision: 'approved', by: principalId })
            toast.success(t('waiting.marksApproved'), { description: what })
          },
          onReject: () => {
            decideMarks({ examId: m.examId, sectionId: m.sectionId, subjectId: m.subjectId, decision: 'returned', by: principalId })
            toast.info(t('waiting.marksSentBack'), { description: t('waiting.marksSentBackDesc', { who, what }) })
          },
        }
      }
      case 'exam': {
        // The queue's title/detail are English ("<exam>: publish marks", "4 sections"), so they are rebuilt from the exam.
        const exam = getAllExams().find((e) => e.id === i.examId)
        const name = exam?.name ?? i.examId
        return {
          who: t('waiting.examCell'),
          module: 'aca',
          chip: t('waiting.publish'),
          headline: t('waiting.exam.title', { exam: name }),
          detail: exam ? t('waiting.exam.sections', { count: exam.sectionIds.length }) : i.detail,
          meta: t('waiting.exam.meta'),
          approveLabel: t('waiting.publish'),
          rejectLabel: t('waiting.sendBack'),
          onApprove: () => {
            // Same action as the exam cell's Publish results: dated today, report cards, and the audit log.
            publishExam(i.examId)
            toast.success(t('waiting.marksPublished'), { description: t('waiting.marksPublishedDesc', { exam: name }) })
          },
          onReject: () => {
            setExamStatus(i.examId, 'marks_entry')
            toast.info(t('waiting.sentBackToTeachers'), { description: name })
          },
        }
      }
    }
  }
}
