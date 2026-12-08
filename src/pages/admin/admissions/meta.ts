import { FileUp, Footprints, Globe, MapPin, MessageCircle, Phone, Tent, Users, type LucideIcon } from 'lucide-react'
import type { EnquirySource, EnquiryStage } from '@/mock'

export const STAGE_LABEL: Record<EnquiryStage, string> = {
  new: 'New',
  contacted: 'Contacted',
  visit: 'Visit scheduled',
  applied: 'Applied',
  test: 'Test / interaction',
  offered: 'Offered',
  admitted: 'Admitted',
  lost: 'Lost',
}

/** Board columns in order. Lost sits collapsed after them. */
export const BOARD_STAGES: EnquiryStage[] = ['new', 'contacted', 'visit', 'applied', 'test', 'offered', 'admitted']

export const SOURCE_META: Record<EnquirySource, { label: string; icon: LucideIcon }> = {
  website: { label: 'Website', icon: Globe },
  'walk-in': { label: 'Walk-in', icon: Footprints },
  whatsapp: { label: 'WhatsApp', icon: MessageCircle },
  referral: { label: 'Referral', icon: Users },
  phone: { label: 'Phone', icon: Phone },
  // Real schools' leads (Phase 4).
  field: { label: 'Field visit', icon: MapPin },
  fair: { label: 'Fair', icon: Tent },
  import: { label: 'Import', icon: FileUp },
}

/** The sources a school's enquiries can have: the demo's five, or the real leads' seven (no WhatsApp). */
export const sourcesFor = (real: boolean): EnquirySource[] =>
  real ? ['field', 'walk-in', 'phone', 'website', 'referral', 'fair', 'import'] : ['website', 'walk-in', 'whatsapp', 'referral', 'phone']

export const CLASS_OPTIONS = ['LKG', 'UKG', ...Array.from({ length: 12 }, (_, i) => String(i + 1))]

/** "4" → "Class 4"; "LKG" stays "LKG". */
export const classLabel = (c: string) => (/^\d+$/.test(c) ? `Class ${c}` : c)
