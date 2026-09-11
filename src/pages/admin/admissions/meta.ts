import { Footprints, Globe, MessageCircle, Phone, Users, type LucideIcon } from 'lucide-react'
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
}

export const CLASS_OPTIONS = ['LKG', 'UKG', ...Array.from({ length: 12 }, (_, i) => String(i + 1))]

/** "4" → "Class 4"; "LKG" stays "LKG". */
export const classLabel = (c: string) => (/^\d+$/.test(c) ? `Class ${c}` : c)
