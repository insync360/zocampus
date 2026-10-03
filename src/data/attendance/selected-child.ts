// The parent screens' selected child (the sidebar's switcher, else the first child), for loaders that run before the
// screen renders (Prompt 14). Same rule as ParentHome and ParentAttendance.
import { getChildrenOf } from '@/mock'
import { useLiveData, useSession } from '@/store'

export function useSelectedChildId(): string | undefined {
  useLiveData()
  const user = useSession((s) => s.currentUser)
  const selectedId = useSession((s) => s.selectedChildId)
  const children = user ? getChildrenOf(user.id) : []
  return (children.find((ch) => ch.id === selectedId) ?? children[0])?.id
}
