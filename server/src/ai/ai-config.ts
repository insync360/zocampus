// The AI provider's configuration ("Write with AI" in Compose), read with the rest by loadConfig. Like the messaging
// providers it is WIRED only on staging and production, when it is named and the owner approved it:
//
//   AI_PROVIDER            bedrock | none (default none). bedrock: Claude on Amazon Bedrock's Messages endpoint
//                          (bedrock-mantle), signed with the instance role; no key. The role needs
//                          bedrock-mantle:CreateInference on the model, and the account needs access to it.
//   AI_PROVIDER_APPROVED   true once the owner approved it. From ap-south-1 Bedrock routes these requests globally, so
//                          the text the office types (no student data) may be processed outside India.
//   AI_MODEL               default anthropic.claude-opus-5-5
//   AI_REGION              default AWS_REGION
//
// Not wired: the demo school gets the sample writer (shared/circular-draft.ts), any other school no "Write with AI".
import { z } from 'zod'

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

export const DEFAULT_AI_MODEL = 'anthropic.claude-opus-5-5'

export const aiEnvSchema = z.object({
  AI_PROVIDER: optional(z.enum(['bedrock', 'none'])),
  AI_PROVIDER_APPROVED: optional(z.enum(['true', 'false'])),
  AI_MODEL: optional(z.string().regex(/^anthropic\.claude-[a-z0-9-]{1,60}$/, 'must be a Bedrock Claude model id')),
  AI_REGION: optional(z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/, 'must be an AWS region such as ap-south-1')),
})

export type AiEnv = z.output<typeof aiEnvSchema>

/** undefined: no provider is wired. */
export type AiConfig = { provider: 'bedrock'; model: string; region: string } | undefined

export function aiConfigProblems(env: AiEnv & { AWS_REGION?: string }, nodeEnv: string): [string, string][] {
  const problems: [string, string][] = []
  if (env.AI_PROVIDER_APPROVED === 'true' && nodeEnv !== 'production') {
    problems.push(['AI_PROVIDER_APPROVED', 'must not be true outside production: development and tests never call it'])
  }
  if (env.AI_PROVIDER_APPROVED === 'true' && env.AI_PROVIDER === 'bedrock' && !env.AI_REGION && !env.AWS_REGION) {
    problems.push(['AI_REGION', 'AI_REGION or AWS_REGION is required with AI_PROVIDER=bedrock'])
  }
  return problems
}

export function toAiConfig(env: AiEnv & { AWS_REGION?: string }, nodeEnv: string): AiConfig {
  const region = env.AI_REGION ?? env.AWS_REGION
  if (nodeEnv !== 'production' || env.AI_PROVIDER !== 'bedrock' || env.AI_PROVIDER_APPROVED !== 'true' || !region) {
    return undefined
  }
  return { provider: 'bedrock', model: env.AI_MODEL ?? DEFAULT_AI_MODEL, region }
}
