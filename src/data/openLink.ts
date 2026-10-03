/**
 * Opens a link that is fetched first (a signed download link) in a new tab. The tab opens synchronously, inside the
 * click, so popup blockers allow it; it is pointed at the link once it arrives, or closed if fetching fails.
 */
export function openFetchedLink(getUrl: () => Promise<string | null>, onError: (error: unknown) => void): void {
  const tab = window.open('', '_blank')
  if (tab) tab.opener = null
  getUrl().then(
    (url) => {
      if (url && tab) tab.location.href = url
      // A blocked popup: download in this tab (the link is a download, so the page stays).
      else if (url) window.location.assign(url)
      else tab?.close()
    },
    (error: unknown) => {
      tab?.close()
      onError(error)
    },
  )
}
