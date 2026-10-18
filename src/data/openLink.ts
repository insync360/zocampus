/**
 * A download link the app may open: https anywhere (S3's presigned links), or a path on this origin (the local file
 * store's /api/dev/files links). Anything else (javascript:, data:, blob:, http: elsewhere) is null.
 */
export function safeDownloadUrl(raw: string, origin: string): string | null {
  let url: URL
  try {
    url = new URL(raw, origin)
  } catch {
    return null
  }
  if (url.protocol === 'https:') return url.href
  if (url.protocol === 'http:' && url.origin === origin) return url.href
  return null
}

/**
 * Opens a link that is fetched first (a signed download link) in a new tab. The tab opens synchronously, inside the
 * click, so popup blockers allow it; it is pointed at the link once it arrives, or closed if fetching fails.
 */
export function openFetchedLink(getUrl: () => Promise<string | null>, onError: (error: unknown) => void): void {
  const tab = window.open('', '_blank')
  if (tab) tab.opener = null
  getUrl().then(
    (fetched) => {
      // The blank tab is our own origin until it navigates, so only a web link may be opened in it (Prompt 36).
      const url = fetched === null ? null : safeDownloadUrl(fetched, window.location.origin)
      if (fetched !== null && url === null) {
        tab?.close()
        onError(new Error('That download link is not a web address.'))
        return
      }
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
