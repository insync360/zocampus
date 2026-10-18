// zod request validation. Use it as route middleware; the parsed, typed value is then on c.req.valid(target):
//
//   router.post('/students', idempotent(), validate('json', createStudent), (c) => {
//     const input = c.req.valid('json')   // typed from the schema
//   })
//
// A failure is a 400 validation_failed whose details list each problem's path and message. The rejected values are
// never echoed back (they may be personal data).
import type { ValidationTargets } from 'hono'
import { validator } from 'hono/validator'
import type { z } from 'zod'
import { AppError } from '../lib/errors'

export interface ValidationIssue {
  path: string
  message: string
  code: string
}

export function toValidationIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
    code: issue.code,
  }))
}

const VALIDATES = Symbol.for('school-os.route-validation')

export function validate<Target extends keyof ValidationTargets, Schema extends z.ZodType>(
  target: Target,
  schema: Schema,
) {
  const handler = validator(target, async (value): Promise<z.output<Schema>> => {
    const result = await schema.safeParseAsync(value)
    if (!result.success) {
      throw new AppError('validation_failed', 'Some fields are missing or invalid.', {
        details: toValidationIssues(result.error),
      })
    }
    return result.data
  })
  // Tagged with what it validates, so route-inventory.test.ts can check every route's params and body (Prompt 36).
  return Object.assign(handler, { [VALIDATES]: target })
}

/** The target a validate() handler checks ('json', 'param', 'query', ...), if the handler is one. */
export function validatedTarget(handler: unknown): keyof ValidationTargets | undefined {
  return (handler as Record<symbol, keyof ValidationTargets | undefined> | null)?.[VALIDATES]
}
