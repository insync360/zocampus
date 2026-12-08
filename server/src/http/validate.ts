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
const SCHEMA = Symbol.for('school-os.route-validation-schema')

/** The path to the first string (or key) holding a NUL character, if any. Depth-limited: input is JSON at most. */
function nulPath(value: unknown, path: string[], depth = 0): string[] | null {
  if (typeof value === 'string') return value.includes('\u0000') ? path : null
  if (depth > 32 || value === null || typeof value !== 'object') return null
  for (const [key, inner] of Object.entries(value)) {
    if (key.includes('\u0000')) return [...path, key.replaceAll('\u0000', '')]
    const found = nulPath(inner, [...path, key], depth + 1)
    if (found) return found
  }
  return null
}

export interface ValidateOptions {
  /**
   * A route's own refusal for some failures (e.g. 422 consent_required for a visit photo without consent): given the
   * issues, an error to throw instead of the usual 400 validation_failed, or undefined to keep that.
   */
  refuse?: (issues: ValidationIssue[]) => AppError | undefined
}

export function validate<Target extends keyof ValidationTargets, Schema extends z.ZodType>(
  target: Target,
  schema: Schema,
  options: ValidateOptions = {},
) {
  const handler = validator(target, async (value): Promise<z.output<Schema>> => {
    // Postgres text can't hold a NUL character: one would reach the database and fail there as a 500 (Prompt 36: ZAP
    // found it on a search). Refused here for every route and every target, kept keys or not.
    const nul = nulPath(value, [])
    if (nul) {
      throw new AppError('validation_failed', 'Some fields are missing or invalid.', {
        details: [{ path: nul.join('.'), message: 'Remove the NUL character.', code: 'nul_character' }],
      })
    }
    const result = await schema.safeParseAsync(value)
    if (!result.success) {
      const issues = toValidationIssues(result.error)
      throw (
        options.refuse?.(issues) ??
        new AppError('validation_failed', 'Some fields are missing or invalid.', { details: issues })
      )
    }
    return result.data
  })
  // Tagged with what it validates, so route-inventory.test.ts can check every route's params and body (Prompt 36).
  return Object.assign(handler, { [VALIDATES]: target, [SCHEMA]: schema })
}

/** The schema a validate() handler checks with (the IDOR matrix builds valid bodies from it). */
export function validatedSchema(handler: unknown): z.ZodType | undefined {
  return (handler as Record<symbol, z.ZodType | undefined> | null)?.[SCHEMA]
}

/** The target a validate() handler checks ('json', 'param', 'query', ...), if the handler is one. */
export function validatedTarget(handler: unknown): keyof ValidationTargets | undefined {
  return (handler as Record<symbol, keyof ValidationTargets | undefined> | null)?.[VALIDATES]
}
