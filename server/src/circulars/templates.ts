// The school's message templates (Prompt 22; Communication → Templates, migration 0008's message_templates): six
// templates in English, Hindi, Kannada and Telugu every school starts with (shared/message-templates.ts; migration
// 0049 gave existing schools the Telugu). Their key ("tpl-ptm-invite") is their id in the API and the app. The office
// edits the title and the four bodies; a circular written from one keeps its template, so parents can read it in
// Hindi, Kannada or Telugu ("Translate").
import { sql } from 'drizzle-orm'
import { TEMPLATE_LANGS, type ApiMessageTemplate, type TemplateLang, type TemplateUpdateBody } from '@shared/circulars'
import type { SchoolScope } from '../db/school-scope'

type TemplateRow = {
  id: string
  key: string
  name: string
  use_note: string | null
  title: string
  variables: string[]
  bodies: Record<string, unknown>
}

function toTemplate(row: TemplateRow): ApiMessageTemplate {
  const bodies = Object.fromEntries(
    TEMPLATE_LANGS.map((l) => [l, typeof row.bodies[l] === 'string' ? (row.bodies[l] as string) : '']),
  ) as Record<TemplateLang, string>
  return {
    id: row.key,
    name: row.name,
    use: row.use_note ?? '',
    title: row.title,
    variables: row.variables,
    bodies,
  }
}

const COLUMNS = sql`id, key, name, use_note, title, variables, bodies`

export async function listTemplates(scope: SchoolScope): Promise<ApiMessageTemplate[]> {
  const { rows } = await scope.tx.execute<TemplateRow>(sql`SELECT ${COLUMNS} FROM message_templates ORDER BY key`)
  return rows.map(toTemplate)
}

/** A template by its key, with its row id (circulars refer to the row). */
export async function findTemplate(
  scope: SchoolScope,
  key: string,
): Promise<(ApiMessageTemplate & { rowId: string }) | null> {
  const { rows } = await scope.tx.execute<TemplateRow>(sql`SELECT ${COLUMNS} FROM message_templates WHERE key = ${key}`)
  const row = rows[0]
  return row ? { ...toTemplate(row), rowId: row.id } : null
}

/**
 * Saves a template's title and bodies (the RESTRICTIVE policy of migration 0018 also requires the transaction's actor
 * to be the school's admin or principal). Returns it before and after, or null when there is no such template.
 */
export async function updateTemplate(
  scope: SchoolScope,
  key: string,
  body: TemplateUpdateBody,
): Promise<{ before: ApiMessageTemplate; after: ApiMessageTemplate } | null> {
  const before = await findTemplate(scope, key)
  if (!before) return null
  // A language the edit left out (Telugu, from a client from before it) keeps its saved text; one never saved stays out.
  const bodies = Object.fromEntries(
    TEMPLATE_LANGS.flatMap((l) => {
      const text = body.bodies[l]?.trim() ?? before.bodies[l]
      return text ? [[l, text]] : []
    }),
  )
  const { rows } = await scope.tx.execute<TemplateRow>(sql`
    UPDATE message_templates SET title = ${body.title.trim()}, bodies = ${JSON.stringify(bodies)}::jsonb
     WHERE key = ${key}
    RETURNING ${COLUMNS}`)
  const row = rows[0]
  if (!row) return null
  const { rowId: _rowId, ...was } = before
  return { before: was, after: toTemplate(row) }
}
