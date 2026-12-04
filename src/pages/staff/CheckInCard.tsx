import { useState } from 'react'
import { LogOut, MapPin } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatTime } from '@/lib/format'
import { useT } from '@/i18n'
import { getStaffToday } from '@/mock'
import { useLiveData } from '@/store'
import { schoolNowTime } from '@/data/attendance/today'
import { useAttendanceOfficeActions } from '@/data/attendance/office-actions'
import { actionErrorMessage } from '@/data/people/actions'
import { ConfirmDialog, toast } from '@/components/app'
import { Button } from '@/components/ui/button'

/**
 * Today's check-in and check-out for one staff member: the same record (getStaffToday), the same actions
 * (useAttendanceOfficeActions: the API in a signed-in session, the server's clock sets the time) and the same words as
 * Teacher Today's card. `large` gives phone-first screens a taller button and bigger type.
 */
export function CheckInCard({ staffId, large = false }: { staffId: string; large?: boolean }) {
  useLiveData()
  const t = useT('teacher')
  const { checkIn, checkOut } = useAttendanceOfficeActions()
  const [checking, setChecking] = useState(false)
  // Checking out asks first: the server takes one check-out a day and refuses a second check-in (school feedback, Dec 2026).
  const [confirmOut, setConfirmOut] = useState(false)
  const record = getStaffToday(staffId)

  async function check(way: 'in' | 'out') {
    if (checking) return
    setChecking(true)
    const now = schoolNowTime()
    try {
      if (way === 'in') {
        await checkIn(staffId)
        toast.success(t('today.checkedIn'), { description: t('today.checkedInToast', { time: formatTime(getStaffToday(staffId)?.checkIn ?? now) }) })
      } else {
        await checkOut(staffId)
        toast.success(t('today.checkedOut'), { description: t('today.checkedOutToast', { time: formatTime(getStaffToday(staffId)?.checkOut ?? now) }) })
      }
    } catch (error) {
      toast.error(t(way === 'in' ? 'today.checkInFailed' : 'today.checkOutFailed'), { description: actionErrorMessage(error) })
    } finally {
      setChecking(false)
    }
  }

  const title = large ? 'text-base font-bold text-ink' : 'text-sm font-semibold text-ink'
  const hint = large ? 'text-sm text-ink3' : 'text-xs text-ink3'
  const button = cn('mt-3 w-full', large && 'h-12 text-base')

  return (
    <section aria-label={t('today.checkIn')} className="rounded-card border border-line bg-paper p-4">
      {!record?.checkIn ? (
        <>
          <p className={title}>{t('today.notCheckedIn')}</p>
          <p className={hint}>{t('today.checkInHint')}</p>
          <Button className={button} disabled={checking} onClick={() => void check('in')}>
            <MapPin />
            {t('today.checkIn')}
          </Button>
        </>
      ) : !record.checkOut ? (
        <>
          <p className={cn('flex items-center gap-2', title)}>
            <MapPin className="size-4 shrink-0 text-role" aria-hidden />
            {t('today.checkedInAt', { time: formatTime(record.checkIn) })}
          </p>
          <Button variant="outline" className={button} disabled={checking} onClick={() => setConfirmOut(true)}>
            <LogOut />
            {t('today.checkOut')}
          </Button>
        </>
      ) : (
        <>
          <p className={cn('flex items-center gap-2', title)}>
            <MapPin className="size-4 shrink-0 text-ink3" aria-hidden />
            {t('today.checkedOutAt', { time: formatTime(record.checkOut) })}
          </p>
          <p className={cn('pl-6', hint)}>{t('today.checkedInSummary', { time: formatTime(record.checkIn) })}</p>
        </>
      )}
      <ConfirmDialog
        open={confirmOut}
        onOpenChange={setConfirmOut}
        title={t('today.checkOutConfirmTitle')}
        description={record?.checkIn ? t('today.checkOutConfirmDesc', { time: formatTime(record.checkIn) }) : t('today.checkOutConfirmDescNoTime')}
        confirmLabel={t('today.checkOut')}
        cancelLabel={t('today.checkOutStay')}
        onConfirm={() => void check('out')}
      />
    </section>
  )
}
