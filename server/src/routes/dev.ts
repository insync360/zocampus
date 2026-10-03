// /api/dev/* exists only with NODE_ENV=development or test (app.ts mounts it only when the outbox exists, which
// createAuthDeps makes only outside production).
//   GET    /api/dev/outbox?to=+919845022187   what the log transport "delivered" (codes, links, test messages), newest last
//   DELETE /api/dev/outbox                    empties it
//   PUT    /api/dev/files/<token>             the local file store's signed upload link (storage/local.ts)
//   GET    /api/dev/files/<token>             its signed download link
// The file routes are public like an S3 presigned URL: the signed, expiring token is the permission, and it names
// exactly one key, method, type and size.
import { Hono } from 'hono'
import type { DevOutbox } from '../messaging/outbox'
import { normalizeIdentifier } from '../auth/phone'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import type { FileStore } from '../storage/files'
import { LocalFileStore } from '../storage/local'

export function devRoutes(outbox: DevOutbox, files?: FileStore) {
  const r = new Hono<AppEnv>()
  r.get('/outbox', permission('public'), (c) => {
    const raw = c.req.query('to')
    const to = raw ? (normalizeIdentifier(raw)?.value ?? raw) : undefined
    return c.json({ messages: outbox.list(to) })
  })
  r.delete('/outbox', permission('public'), (c) => {
    outbox.clear()
    return c.json({ cleared: true })
  })

  if (files instanceof LocalFileStore) {
    const local = files
    r.put('/files/:token', permission('public'), async (c) => {
      const grant = local.verify(c.req.param('token'), 'PUT')
      if (!grant) throw new AppError('forbidden', 'This upload link is not valid or has expired.')
      const contentType = c.req.header('content-type')?.split(';')[0]?.trim()
      const data = new Uint8Array(await c.req.arrayBuffer())
      if (!(await local.write(grant, contentType, data))) {
        throw new AppError('bad_request', 'The file does not match the upload link (type or size).')
      }
      return c.body(null, 200)
    })
    r.get('/files/:token', permission('public'), async (c) => {
      const grant = local.verify(c.req.param('token'), 'GET')
      if (!grant) throw new AppError('forbidden', 'This download link is not valid or has expired.')
      const file = await local.read(grant.key)
      if (!file) throw new AppError('not_found', 'No such file.')
      return c.body(new Uint8Array(file.data), 200, {
        'content-type': grant.contentType ?? file.contentType ?? 'application/octet-stream',
        'content-disposition': `attachment; filename="${grant.fileName ?? 'file'}"`,
      })
    })
  }
  return r
}
