import type { ComponentProps } from 'react'
import { toast as sonner, type ExternalToast } from 'sonner'
import { Toaster as UIToaster } from '@/components/ui/sonner'
import { useT } from '@/i18n'

/** Mounted once in main.tsx. The toast region's screen-reader label follows the app language. */
export function Toaster(props: ComponentProps<typeof UIToaster>) {
  const t = useT('shell')
  return <UIToaster containerAriaLabel={t('notifications')} {...props} />
}

/**
 * Toast helpers. The message reuses the button's action name:
 * "Mark attendance" → toast.success('Attendance marked').
 */
export const toast = {
  success: (message: string, opts?: ExternalToast) => sonner.success(message, opts),
  info: (message: string, opts?: ExternalToast) => sonner.info(message, opts),
  error: (message: string, opts?: ExternalToast) => sonner.error(message, opts),
}
