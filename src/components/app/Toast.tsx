import { toast as sonner, type ExternalToast } from 'sonner'

export { Toaster } from '@/components/ui/sonner'

/**
 * Toast helpers. The message reuses the button's action name:
 * "Mark attendance" → toast.success('Attendance marked').
 */
export const toast = {
  success: (message: string, opts?: ExternalToast) => sonner.success(message, opts),
  info: (message: string, opts?: ExternalToast) => sonner.info(message, opts),
  error: (message: string, opts?: ExternalToast) => sonner.error(message, opts),
}
