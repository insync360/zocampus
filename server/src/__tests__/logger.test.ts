import { Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { createLogger } from '../lib/logger'

function capture() {
  const lines: Record<string, unknown>[] = []
  const stream = new Writable({
    write(chunk, _encoding, done) {
      for (const line of String(chunk).split('\n').filter(Boolean)) lines.push(JSON.parse(line))
      done()
    },
  })
  return { lines, stream }
}

describe('createLogger', () => {
  it('writes one JSON object per line with a level label, an ISO time and the release', () => {
    const { lines, stream } = capture()
    const log = createLogger({ level: 'info', release: 'abc123', destination: stream })
    log.info({ requestId: 'r1', status: 200 }, 'request done')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      level: 'info',
      release: 'abc123',
      requestId: 'r1',
      status: 200,
      msg: 'request done',
    })
    expect(String(lines[0]!.time)).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('masks personal data in fields, the message and errors', () => {
    const { lines, stream } = capture()
    const log = createLogger({ level: 'info', release: 'dev', destination: stream })
    log.child({ requestId: 'r2' }).warn(
      {
        guardian: { name: 'Rakesh Sharma', phone: '9876543210' },
        note: 'mail a@b.in',
        err: new Error('no user 9876543210'),
      },
      'lookup for 9876543210 by x@y.com failed',
    )
    const line = lines[0]!
    const text = JSON.stringify(line)
    expect(text).not.toContain('9876543210')
    expect(text).not.toContain('Rakesh')
    expect(text).not.toContain('a@b.in')
    expect(text).not.toContain('x@y.com')
    expect(line.msg).toBe('lookup for [phone] by [email] failed')
    expect(line.guardian).toEqual({ name: '[redacted]', phone: '[redacted]' })
    expect((line.err as { message: string; stack: string }).message).toBe('no user [phone]')
    expect((line.err as { stack: string }).stack).toContain('no user [phone]')
    expect(line.requestId).toBe('r2')
  })

  it('masks personal data passed in child bindings', () => {
    const { lines, stream } = capture()
    const log = createLogger({ level: 'info', release: 'dev', destination: stream })
    log.child({ email: 'p@q.in' }).info('hi')
    expect(lines[0]!.email).toBe('[redacted]')
  })

  it('respects the level', () => {
    const { lines, stream } = capture()
    const log = createLogger({ level: 'warn', release: 'dev', destination: stream })
    log.info('quiet')
    log.error('loud')
    expect(lines.map((l) => l.msg)).toEqual(['loud'])
  })
})

describe('createLogger with errors as the message', () => {
  it('masks the message pino takes from an error logged on its own', () => {
    const { lines, stream } = capture()
    const log = createLogger({ level: 'info', release: 'dev', destination: stream })
    log.error(new Error('student phone 9876543210 a@b.com'))
    log.error({ err: new Error('guardian x@y.in') })
    log.error(new Error('raw 9876543210'), 'custom message for 9876543210')
    expect(lines.map((l) => l.msg)).toEqual([
      'student phone [phone] [email]',
      'guardian [email]',
      'custom message for [phone]',
    ])
    expect(JSON.stringify(lines)).not.toMatch(/9876543210|a@b\.com|x@y\.in/)
    expect((lines[0]!.err as { type: string }).type).toBe('Error')
  })
})

describe('createLogger printf arguments', () => {
  it('masks objects interpolated with %o and %j', () => {
    const { lines, stream } = capture()
    const log = createLogger({ level: 'info', release: 'dev', destination: stream })
    log.info('saved %o and %j', { guardianName: 'Kavita', phone: '9876543210' }, { email: 'k@x.in' })
    expect(JSON.stringify(lines)).not.toMatch(/Kavita|9876543210|k@x\.in/)
  })
})
