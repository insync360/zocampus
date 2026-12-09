// Sending a file to an upload ticket's signed URL (S3, or the local store in development): homework attachments and
// claim receipts, on the web and in the app. Pure: the platform passes its own `fetch` and its own body (the browser a
// Blob or File, the app whatever its fetch takes for a picked file), so nothing here depends on Blob.

/** The part of a fetch an upload needs. The browser's fetch fits as it is; B is whatever body the platform sends. */
export type UploadFetch<B> = (
  url: string,
  init: { method: 'PUT'; headers: Record<string, string>; body: B },
) => Promise<{ status: number }>

/** The upload was refused or failed (a non-2xx answer): nothing was attached. */
export class UploadError extends Error {
  override name = 'UploadError'
  constructor(readonly status: number) {
    super(`The file could not be uploaded (${status}).`)
  }
}

/** PUTs `body` to the ticket's URL with the ticket's headers (a signed URL takes exactly those). */
export async function putUpload<B>(
  fetch: UploadFetch<B>,
  ticket: { url: string; headers: Record<string, string> },
  body: B,
): Promise<void> {
  const response = await fetch(ticket.url, { method: 'PUT', headers: ticket.headers, body })
  if (response.status < 200 || response.status >= 300) throw new UploadError(response.status)
}
