// Translated wording shared by the principal screens (Prompt 31).
import { formatDate, formatINRShort, formatTime, parseISODate } from '@/lib/format'
import type { TFunction } from '@/i18n'
import type { ApiAttentionAlert } from '@shared/dashboards'
import {
  ATTENDANCE_THRESHOLD,
  calendarEvents,
  getSchoolFeeStats,
  getSchoolRegisters,
  getSchoolSyllabus,
  getStudentsBelow75,
  sectionLabel,
  subjectShort,
  TODAY_ISO,
  type AttentionAlert,
} from '@/mock'

/**
 * An alert from getAttentionAlerts() in the active language. The selector's wording is English, so each kind is
 * rebuilt from the same selectors it uses. Teacher names and the fee-due event title are mock data and stay as they are.
 */
export function alertText(a: AttentionAlert, t: TFunction<'principal'>): { title: string; meta: string } {
  // Prompt 27: in an API session the alert is the server's; it is worded here from the server's own numbers.
  if (a.api) return apiAlertText(a.api, t)
  switch (a.kind) {
    case 'syllabus-behind':
      return {
        title: t('alert.syllabusBehind.title', { count: a.count }),
        meta: getSchoolSyllabus()
          .filter((r) => r.gap > 10)
          .map((r) => t('alert.syllabusBehind.item', { class: `${sectionLabel(r.sectionId)} ${subjectShort(r.subjectId)}`, gap: r.gap }))
          .join(', '),
      }
    case 'low-attendance':
      return {
        title: t('alert.lowAttendance.title', { count: a.count, threshold: ATTENDANCE_THRESHOLD }),
        meta: t('alert.lowAttendance.meta', { here: getStudentsBelow75().length }),
      }
    case 'stale-progress':
      // Meta is the teachers' names.
      return { title: t('alert.stale.title', { count: a.count }), meta: a.meta }
    case 'fees-pending': {
      const feeDue = calendarEvents.find((e) => e.type === 'fee_due' && e.date >= TODAY_ISO)
      return {
        title: t('alert.fees.title', { count: a.count, amount: formatINRShort(getSchoolFeeStats().outstanding) }),
        // With a fee due: "<event title> · <date>" (mock title, date already in the active language).
        meta: feeDue ? a.meta : t('alert.fees.metaNone'),
      }
    }
    case 'unmarked-registers': {
      const registers = getSchoolRegisters()
      const unmarked = registers.filter((r) => r.present == null)
      const late = registers.filter((r) => r.present != null && (r.markedAt ?? '') > '10:30')
      const lateList = late.map((r) => t('alert.unmarked.lateItem', { section: r.label, time: formatTime(r.markedAt ?? '') })).join(', ')
      return {
        title: t('alert.unmarked.title', { count: a.count }),
        meta: [unmarked.map((r) => `${r.label} (${r.classTeacher})`).join(', '), late.length ? t('alert.unmarked.late', { list: lateList }) : ''].filter(Boolean).join(' · '),
      }
    }
  }
}

function apiAlertText(a: ApiAttentionAlert, t: TFunction<'principal'>): { title: string; meta: string } {
  switch (a.kind) {
    case 'syllabus-behind':
      return {
        title: t('alert.syllabusBehind.title', { count: a.count }),
        meta: a.items.map((i) => t('alert.syllabusBehind.item', { class: `${i.classLabel} ${i.subject}`, gap: i.gap })).join(', '),
      }
    case 'low-attendance':
      return { title: t('alert.lowAttendance.title', { count: a.count, threshold: a.threshold }), meta: t('alert.lowAttendance.metaYear') }
    case 'stale-progress':
      // Meta is the teachers' names.
      return { title: t('alert.stale.title', { count: a.count }), meta: a.teachers.join(', ') }
    case 'fees-pending':
      return {
        title: t('alert.fees.title', { count: a.count, amount: formatINRShort(a.outstandingPaise / 100) }),
        // The calendar's own title (data), with its date in the active language.
        meta: a.feeDue ? `${a.feeDue.title} · ${formatDate(parseISODate(a.feeDue.date))}` : t('alert.fees.metaOverdue'),
      }
    case 'unmarked-registers': {
      const lateList = a.late.map((r) => t('alert.unmarked.lateItem', { section: r.label, time: formatTime(r.markedAt) })).join(', ')
      return {
        title: t('alert.unmarked.title', { count: a.count }),
        meta: [a.unmarked.map((r) => (r.classTeacher ? `${r.label} (${r.classTeacher})` : r.label)).join(', '), a.late.length ? t('alert.unmarked.late', { list: lateList }) : '']
          .filter(Boolean)
          .join(' · '),
      }
    }
  }
}

/** "Half day" / "1 day" / "3 days" for a leave request (leaveDays() gives 0.5 for a half day). */
export const daysLabel = (n: number, tc: TFunction<'common'>) => (n === 0.5 ? tc('att.halfDay') : tc('days', { count: n }))

/** "14% behind" / "3% ahead" / "On track" for a syllabus gap (same bands as gapStatus in ../class/syllabus). */
export function gapLabel(actualPct: number, expectedPct: number, t: TFunction<'principal'>): string {
  const gap = expectedPct - actualPct
  return gap > 0 ? t('gap.behind', { n: gap }) : gap < 0 ? t('gap.ahead', { n: -gap }) : t('gap.onTrack')
}
