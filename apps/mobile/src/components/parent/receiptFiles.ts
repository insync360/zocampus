// The receipt PDFs' files and the app-wide "one document at a time" state. A fee receipt names the child and the
// family's payments, so our PDFs don't stay in the cache: they are deleted before each new download and when the
// session ends (sign-out, expiry, changing school).
import { File, Paths } from 'expo-file-system'
import { useSyncExternalStore } from 'react'
import { usePrefs } from '../../store/prefs'

const OURS = /^(Receipt|Payment-record)-.*\.pdf$/

/** A printed file that could not be renamed (it was shared under its own name), deleted with ours. */
let leftover: string | null = null

export function clearReceiptPdfs(): void {
  try {
    for (const entry of Paths.cache.list()) {
      if (entry instanceof File && OURS.test(entry.name)) entry.delete()
    }
  } catch {
    // Nothing to clear, or the cache can't be read: the system clears it in time.
  }
  if (leftover) {
    try {
      const file = new File(leftover)
      if (file.exists) file.delete()
    } catch {
      // Already gone.
    }
    leftover = null
  }
}

/** Moves the printed file to a readable name; the share sheet shows it. Falls back to the printed file's own name. */
export async function named(uri: string, fileName: string): Promise<string> {
  try {
    const file = new File(uri)
    await file.move(new File(Paths.cache, fileName), { overwrite: true })
    return file.uri
  } catch {
    leftover = uri
    return uri
  }
}

// The download in progress (its key), shared by every screen and sheet so they all show the same busy state.
let busy: string | null = null
const listeners = new Set<() => void>()

export const busyStore = {
  get: (): string | null => busy,
  set(key: string | null) {
    busy = key
    for (const listener of listeners) listener()
  },
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

export function useBusyDownload(): string | null {
  return useSyncExternalStore(busyStore.subscribe, busyStore.get, busyStore.get)
}

// The session ended (every path clears the role): delete our PDFs.
usePrefs.subscribe((state, prev) => {
  if (prev.role !== null && state.role === null) clearReceiptPdfs()
})
