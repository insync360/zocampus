import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { formatTime } from '@/lib/format'
import { getPeriodRegister, getTodayPeriods, sectionLabel, subjectShort, TODAY } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { EmptyState, PageHeader } from '@/components/app'

/** /staff/attendance/mark/:sectionId?period=n until the attendance screen is built (next prompt). */
export default function MarkAttendancePlaceholder() {
  useLiveData()
  const { sectionId = '' } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)

  const period = Number(params.get('period')) || undefined
  const slot = period ? getTodayPeriods(user?.id ?? '', TODAY).find((p) => p.sectionId === sectionId && p.period === period) : undefined
  const register = period ? getPeriodRegister(sectionId, period) : undefined
  const subtitle = [
    period && `Period ${period}`,
    slot && subjectShort(slot.subjectId),
    slot && `${formatTime(slot.startTime)}–${formatTime(slot.endTime)}`,
    register && `Submitted ${register.markedAt ? formatTime(register.markedAt) : ''} · ${register.present}/${register.total} present`,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <>
      <PageHeader back={{ to: '/staff', label: 'Today' }} module="att" title={`Mark attendance · ${sectionLabel(sectionId)}`} subtitle={subtitle || undefined} />
      <EmptyState
        module="att"
        title="Coming in the next step"
        description="Keyboard-fast attendance marking is built in the next prompt."
        action={{ label: 'Back to Today', onClick: () => navigate('/staff') }}
      />
    </>
  )
}
