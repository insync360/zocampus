import { useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import type { ModuleKey } from '@/lib/design'
import { formatDate, formatDateTime, parseISODate } from '@/lib/format'
import { getAllExams, getExamsForSection, getLeaveBalance, getStaff, sectionLabel, subjectShort, TODAY_ISO, type PrincipalQueueItem, type ReimbursementClaim } from '@/mock'
import { useDataStore } from '@/store'
import { useHrActions } from '@/data/hr/actions'
import { formatClaimAmount } from '@/data/hr/read'
import { useModerationActions } from '@/data/exams/moderation-actions'
import { cachedExamStaffName, cachedExamsToday } from '@/data/exams/read'
import { actionErrorMessage } from '@/data/people/actions'
import { useDataSource } from '@/data/source'
import { useT, type Key } from '@/i18n'
import { Avatar, ConfirmDialog, ModuleChip, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { dateRange, leaveDays } from '../me/leave'
import { daysLabel } from './labels'
import { useYearWriteBlock } from '@/data/years/mode'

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
  onApprove: () => void | Promise<void>
  /** Absent when there is nothing to send back to (a signed-in session's exam ready to publish). */
  onReject?: () => void | Promise<void>
  /** Asked before onApprove runs, for a step that can't be undone (publishing results). */
  confirm?: { title: string; description: string }
}

/** One request in the principal's "Waiting for you", with Approve / Reject that update the store and toast. */
export function WaitingCard({ item, principalId }: { item: PrincipalQueueItem; principalId: string }) {
  const yearLock = useYearWriteBlock()
  const t = useT('principal')
  const tc = useT('common')
  // Prompt 28: leave and claim decisions go through the API in a signed-in session (the server refuses a person's
  // own request, and one already decided), and through the mock store otherwise.
  const { setLeaveStatus, setClaimStatus } = useHrActions()
  const setExamStatus = useDataStore((s) => s.setExamStatus)
  // Prompt 26: approving or sending back a paper and publishing results go through the API in a signed-in session
  // (the server decides: someone else may have got there first), and through the mock store otherwise.
  const { approvePaper, sendBackPaper, publishExam } = useModerationActions()
  const api = useDataSource() === 'api'
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const view = describe(item)

  /** Runs one decision; a refusal (already approved, sent back or published by someone else) is said, not hidden. */
  async function run(action: (() => void | Promise<void>) | undefined) {
    // One decision at a time: a second click while the first is on its way does nothing.
    if (!action || running.current) return
    running.current = true
    setBusy(true)
    try {
      await action()
    } catch (error) {
      toast.error(t('waiting.failed'), { description: actionErrorMessage(error) })
    } finally {
      running.current = false
      setBusy(false)
    }
  }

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
        {view.onReject && (
          <Button size="sm" variant="outline" onClick={() => void run(view.onReject)} disabled={busy || yearLock.blocked}>
            <X />
            {view.rejectLabel}
          </Button>
        )}
        <Button size="sm" onClick={() => (view.confirm ? setConfirmOpen(true) : void run(view.onApprove))} disabled={busy || yearLock.blocked}>
          <Check />
          {view.approveLabel}
        </Button>
      </div>
      {view.confirm && (
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title={view.confirm.title}
          description={view.confirm.description}
          confirmLabel={view.approveLabel}
          onConfirm={() => void run(view.onApprove)}
        />
      )}
    </li>
  )

  function describe(i: PrincipalQueueItem): CardView {
    switch (i.kind) {
      case 'leave': {
        const l = i.leave
        const person = getStaff(l.staffId)
        const who = person?.name ?? l.staffId
        const range = dateRange(l.from, l.to)
        // Only a balance that has loaded is quoted: an unknown one is left out, never shown as 0.
        const balance = getLeaveBalance(l.staffId).find((b) => b.type === l.type)
        const left = balance?.known ? balance.left : undefined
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
          onApprove: async () => {
            await setLeaveStatus(l.id, 'approved')
            toast.success(t('waiting.leaveApproved'), { description: `${who} · ${l.type} · ${range}` })
          },
          onReject: async () => {
            await setLeaveStatus(l.id, 'rejected')
            toast.info(t('waiting.leaveRejected'), { description: `${who} · ${l.type} · ${range}` })
          },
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
          onApprove: async () => {
            await setClaimStatus(c.id, 'approved')
            toast.success(t('waiting.claimApproved'), { description: t('waiting.claimApprovedDesc', { who, amount: formatClaimAmount(c.amount) }) })
          },
          onReject: async () => {
            await setClaimStatus(c.id, 'rejected')
            toast.info(t('waiting.claimRejected'), { description: `${who} · ${c.id}` })
          },
        }
      }
      case 'marks': {
        const m = i.submission
        const who = getStaff(m.by)?.name ?? cachedExamStaffName(m.by) ?? m.by
        const ref = { examId: m.examId, sectionId: m.sectionId, subjectId: m.subjectId, by: principalId }
        const exam = getExamsForSection(m.sectionId).find((e) => e.id === m.examId)
        const what = `${exam?.name ?? t('waiting.exam')} · ${sectionLabel(m.sectionId)} ${subjectShort(m.subjectId)}`
        return {
          who,
          module: 'aca',
          chip: tc('marks'),
          headline: what,
          detail: t('waiting.marks.detail'),
          meta: t('waiting.marks.submitted', { when: formatDateTime(m.at, (api ? cachedExamsToday() : null) || TODAY_ISO) }),
          approveLabel: tc('approve'),
          rejectLabel: t('waiting.sendBack'),
          onApprove: async () => {
            await approvePaper(ref)
            toast.success(t('waiting.marksApproved'), { description: what })
          },
          onReject: async () => {
            await sendBackPaper(ref)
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
          // Publishing can't be undone: every family sees the results and the report cards are frozen.
          confirm: { title: t('waiting.publishConfirm.title', { exam: name }), description: t('waiting.publishConfirm.desc') },
          onApprove: async () => {
            // Same action as the exam cell's Publish results: dated today, report cards, and the audit log.
            await publishExam(i.examId)
            toast.success(t('waiting.marksPublished'), { description: t('waiting.marksPublishedDesc', { exam: name }) })
          },
          // In a signed-in session an exam is here because every paper is approved: a paper that needs another look is
          // reopened or sent back by the exam cell, paper by paper, not the whole exam from here.
          onReject: api
            ? undefined
            : () => {
                setExamStatus(i.examId, 'marks_entry')
                toast.info(t('waiting.sentBackToTeachers'), { description: name })
              },
        }
      }
    }
  }
}
