import type { ModuleKey, StatusKey } from '@/lib/design'
import { translate } from '@/i18n'
import type { RemarkCategory } from '@/mock'

/** Same bands as the parent attendance summary: 90+ good, 75–90 attention, below 75 action. */
export const attendanceVariant = (pct: number): StatusKey => (pct >= 90 ? 'good' : pct >= 75 ? 'warn' : 'bad')

/** "+91 98450 22187" or "9845022187" → "919845022187" */
const intlDigits = (phone: string) => {
  const d = phone.replace(/\D/g, '')
  return d.length === 10 ? `91${d}` : d
}
export const telHref = (phone: string) => `tel:+${intlDigits(phone)}`
export const waHref = (phone: string) => `https://wa.me/${intlDigits(phone)}`

/** Positive and Needs attention use status pills; Academic and Behaviour use module chips. Labels follow the active language. */
export const REMARK_CATEGORY: Record<RemarkCategory, { label: string; status?: StatusKey; module?: ModuleKey }> = {
  positive: {
    get label() {
      return translate('students', 'category.positive')
    },
    status: 'good',
  },
  attention: {
    get label() {
      return translate('students', 'category.attention')
    },
    status: 'warn',
  },
  academic: {
    get label() {
      return translate('students', 'category.academic')
    },
    module: 'aca',
  },
  behaviour: {
    get label() {
      return translate('students', 'category.behaviour')
    },
    module: 'stu',
  },
}
export const REMARK_ORDER: RemarkCategory[] = ['positive', 'attention', 'academic', 'behaviour']
