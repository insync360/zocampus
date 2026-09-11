import { cn } from '@/lib/utils'

const COLOURS = [
  'bg-stu-tint text-stu',
  'bg-att-tint text-att',
  'bg-aca-tint text-aca',
  'bg-fin-tint text-fin',
  'bg-hr-tint text-hr',
  'bg-com-tint text-com',
  'bg-adm-tint text-adm',
  'bg-ops-tint text-ops',
]

const SIZES = {
  sm: 'size-7 text-[11px]',
  md: 'size-9 text-xs',
  lg: 'size-12 text-base',
  xl: 'size-16 text-xl',
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  const first = parts[0]?.[0] ?? ''
  const last = parts.length > 1 ? parts[parts.length - 1][0] : ''
  return (first + last).toUpperCase()
}

/** Same name → same colour, every time. */
export function avatarColour(name: string): string {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return COLOURS[h % COLOURS.length]
}

interface AvatarProps {
  name: string
  src?: string
  size?: keyof typeof SIZES
  className?: string
}

export function Avatar({ name, src, size = 'md', className }: AvatarProps) {
  return (
    <span
      role="img"
      aria-label={name}
      title={name}
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-bold ring-1 ring-black/5 ring-inset select-none',
        SIZES[size],
        avatarColour(name),
        className,
      )}
    >
      {src ? <img src={src} alt="" className="size-full object-cover" /> : initials(name)}
    </span>
  )
}
