// The AI provider's configuration ("Write with AI" in Compose), read with the rest by loadConfig. Like the messaging
// providers it is WIRED only on staging and production, when it is named and the owner approved it:
//
//   AI_PROVIDER            bedrock | none (default none). bedrock: an OpenAI model on Amazon Bedrock (bedrock-runtime's
//                          Converse API), signed with the instance role; no key. The role needs bedrock:InvokeModel
//                          (infra/modules/compute, ai_model).
//   AI_PROVIDER_APPROVED   true once the owner approved it.
//   AI_MODEL               default openai.gpt-oss-120b-1:0, OpenAI's open-weight model: sold by AWS itself (no
//                          Marketplace agreement) and run in the region named, so in ap-south-1 the text stays in
//                          Mumbai. An inference profile also works: global.openai.gpt-5.4 (routed globally, so the
//                          text may leave India; needs OpenAI's Marketplace agreement) or an in. one (India only).
//   AI_REGION              default AWS_REGION
//
// Not wired: the demo school gets the sample writer (shared/circular-draft.ts), any other school no "Write with AI".
import { z } from 'zod'

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

export const DEFAULT_AI_MODEL = 'openai.gpt-oss-120b-1:0'

export const aiEnvSchema = z.object({
  AI_PROVIDER: optional(z.enum(['bedrock', 'none'])),
  AI_PROVIDER_APPROVED: optional(z.enum(['true', 'false'])),
  AI_MODEL: optional(
    z
      .string()
      .regex(
        /^(openai\.gpt-oss-[0-9a-z-]{1,20}(:\d)?|(global|in)\.openai\.gpt-[a-z0-9.-]{1,60})$/,
        'must be an OpenAI model on Bedrock',
      ),
  ),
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
