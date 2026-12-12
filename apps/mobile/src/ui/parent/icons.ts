// The Stitch exports draw Material Symbols (Outlined); the app keeps lucide-react-native and adds no icon font. Each
// Material Symbol the designs use maps to its nearest Lucide icon here, so every parent screen picks the same one.
import {
  ArrowLeft,
  ArrowUpRight,
  Award,
  Bell,
  BookOpen,
  Calendar,
  CalendarCheck,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  House,
  IdCard,
  Info,
  Mail,
  MailOpen,
  Paperclip,
  Plus,
  School,
  Smartphone,
  Users,
  Wallet,
  X,
  type LucideIcon,
} from 'lucide-react-native'

/** Material Symbol name (as in the exports) → Lucide icon. */
export const MATERIAL_TO_LUCIDE = {
  home: House,
  menu_book: BookOpen,
  account_balance_wallet: Wallet,
  mail: Mail,
  notifications: Bell,
  add: Plus,
  expand_more: ChevronDown,
  chevron_right: ChevronRight,
  arrow_back: ArrowLeft,
  close: X,
  check: Check,
  school: School,
  attach_file: Paperclip,
  schedule: Clock,
  phone_iphone: Smartphone,
  north_east: ArrowUpRight,
  mark_email_unread: MailOpen,
  info: Info,
  family_restroom: Users,
  badge: IdCard,
  event_available: CalendarCheck,
  event: Calendar,
  calendar_today: Calendar,
  calendar_month: CalendarDays,
  description: FileText,
  award_star: Award,
} as const satisfies Record<string, LucideIcon>

export type MaterialSymbol = keyof typeof MATERIAL_TO_LUCIDE

/** The Lucide icon for a Material Symbol name from the designs. */
export const iconFor = (name: MaterialSymbol): LucideIcon => MATERIAL_TO_LUCIDE[name]
