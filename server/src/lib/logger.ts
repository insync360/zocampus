// Structured JSON logs (pino), one object per line, for CloudWatch. Every line passes through the redaction layer,
// so personal data never reaches the logs even when a caller logs a whole object or an error message carries a phone
// number. Request lines also carry requestId and, once sign-in exists, schoolId and userId.
import pino, { type DestinationStream, type Logger } from 'pino'
import type { LogLevel } from '../config'
import { redact, redactErrorText } from './redact'

export type { Logger }

export interface LoggerOptions {
  level: LogLevel
  release: string
  /** Where to write; stdout by default. systemd appends it to /var/log/school-os/app.log, which the CloudWatch agent
   * ships to /school-os/<env>/app. */
  destination?: DestinationStream
}

export function createLogger({ level, release, destination }: LoggerOptions): Logger {
  const logger = pino(
    {
      level,
      base: { release },
      timestamp: pino.stdTimeFunctions.isoTime,
      // redact() below already turns errors into { type, message, stack, ... }; pino's own err serializer would
      // run afterwards and relabel them as "Object".
      serializers: { err: (value: unknown) => value },
      formatters: {
        level: (label) => ({ level: label }),
        log: (object) => redact(object) as Record<string, unknown>,
      },
      hooks: {
        // The message string (and any printf-style arguments) are masked too. pino takes the message of an error
        // passed without one (log.error(err), log.error({ err })) straight from err.message, so supply it masked.
        logMethod(args, method) {
          const [first, ...rest] = args as unknown[]
          const hasMessage = typeof rest[0] === 'string'
          let out: unknown[] = args
          if (first instanceof Error) {
            out = [{ err: first }, hasMessage ? rest[0] : first.message, ...rest.slice(hasMessage ? 1 : 0)]
          } else if (
            !hasMessage &&
            first &&
            typeof first === 'object' &&
            (first as { err?: unknown }).err instanceof Error
          ) {
            out = [first, (first as { err: Error }).err.message, ...rest]
          }
          // Strings are masked as text; objects after the first are printf arguments (%o, %j), masked as objects.
          const masked = out.map((arg, index) =>
            typeof arg === 'string'
              ? redactErrorText(arg)
              : index > 0 && arg !== null && typeof arg === 'object'
                ? redact(arg)
                : arg,
          )
          return method.apply(this, masked as Parameters<typeof method>)
        },
      },
    },
    destination,
  )
  // pino skips formatters for child bindings, so mask them here. Children inherit this through their prototype,
  // so grandchildren are covered too.
  const child = logger.child
  function maskedChild(this: Logger, bindings: pino.Bindings, options?: pino.ChildLoggerOptions): Logger {
    return Reflect.apply(child, this, [redact(bindings), options]) as Logger
  }
  logger.child = maskedChild as unknown as typeof logger.child
  return logger
}
