// The platform's message templates (Prompt 21; migration 0016 platform_message_templates), read by the gateway to give
// each SMS its DLT template and each WhatsApp message its approved template, in the person's language. Schools read
// the registry (app_user SELECT); only the platform changes it. Lookup and rendering rules: shared/messaging.ts.
import { sql } from 'drizzle-orm'
import {
  findTemplate,
  isTemplateKey,
  renderTemplate,
  templateLanguageOf,
  type PlatformTemplate,
  type TemplateKey,
  type TemplateLanguage,
} from '@shared/messaging'
import type { Database } from '../db/pool'

/** A platform template in the language chosen, with its variables filled: what a transport is handed. */
export interface ResolvedTemplate {
  id: string
  key: TemplateKey
  language: TemplateLanguage
  /** The body with its variables filled (what an SMS says; it can hold a sign-in code, so it is never logged). */
  text: string
  /** The variables in the template's order (what a WhatsApp template takes). */
  params: string[]
  dltTemplateId: string | null
  whatsappTemplateName: string | null
  whatsappLanguage: string | null
}

/** Every language's row for the keys asked for. */
export async function loadTemplates(db: Database, keys: readonly TemplateKey[]): Promise<PlatformTemplate[]> {
  if (!keys.length) return []
  const { rows } = await db.execute<{
    id: string
    key: string
    language: string
    body: string
    variables: string[]
    dlt_template_id: string | null
    whatsapp_template_name: string | null
    whatsapp_language: string | null
  }>(sql`
    SELECT id, key, language, body, variables, dlt_template_id, whatsapp_template_name, whatsapp_language
      FROM platform_message_templates
     WHERE key = ANY(${sql.param([...new Set(keys)])}::text[])`)
  return rows
    .filter((r) => isTemplateKey(r.key))
    .map((r) => ({
      id: r.id,
      key: r.key as TemplateKey,
      language: templateLanguageOf(r.language),
      body: r.body,
      variables: r.variables,
      dltTemplateId: r.dlt_template_id,
      whatsappTemplateName: r.whatsapp_template_name,
      whatsappLanguage: r.whatsapp_language,
    }))
}

/** The template for a message in its language (English when that language has none), filled in; undefined if none. */
export function resolveTemplate(
  templates: readonly PlatformTemplate[],
  key: TemplateKey,
  language: string | null | undefined,
  vars: Readonly<Record<string, string>>,
): ResolvedTemplate | undefined {
  const t = findTemplate(templates, key, language)
  if (!t) return undefined
  return {
    id: t.id,
    key: t.key,
    language: t.language,
    text: renderTemplate(t.body, vars),
    params: t.variables.map((v) => vars[v] ?? ''),
    dltTemplateId: t.dltTemplateId,
    whatsappTemplateName: t.whatsappTemplateName,
    whatsappLanguage: t.whatsappLanguage,
  }
}
