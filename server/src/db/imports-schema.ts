// Drizzle definitions of the import tables created by migration 0010 (Prompt 10). The migration is the source of truth
// (constraints, RLS, grants); these must match its columns. School tables: only reachable through withSchool. The
// import code itself writes them with SQL (bulk rows through jsonb), so these serve the seed's reset and tests.
import { boolean, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { IMPORT_STATUSES, type ImportColumn, type ImportMapping, type ImportRowProblem } from '@shared/imports'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const importBatches = pgTable('import_batches', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  kind: text('kind', { enum: ['students', 'staff', 'opening_balances', 'marks', 'boarders'] }).notNull(),
  status: text('status', { enum: IMPORT_STATUSES }).notNull(),
  params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
  fileName: text('file_name').notNull(),
  fileKey: text('file_key').notNull(),
  contentType: text('content_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  columns: jsonb('columns').$type<ImportColumn[]>(),
  mapping: jsonb('mapping').$type<ImportMapping>(),
  date1904: boolean('date1904').notNull().default(false),
  totalRows: integer('total_rows'),
  newRows: integer('new_rows'),
  existingRows: integer('existing_rows'),
  errorRows: integer('error_rows'),
  progressPhase: text('progress_phase', { enum: ['inspect', 'validate', 'commit'] }),
  progressDone: integer('progress_done'),
  progressTotal: integer('progress_total'),
  problem: text('problem'),
  created: jsonb('created').$type<Record<string, number>>(),
  createdBy: uuid('created_by').notNull(),
  validatedAt: timestamptz('validated_at'),
  committedBy: uuid('committed_by'),
  committedAt: timestamptz('committed_at'),
  undoneBy: uuid('undone_by'),
  undoneAt: timestamptz('undone_at'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const importRows = pgTable(
  'import_rows',
  {
    schoolId: uuid('school_id').notNull(),
    batchId: uuid('batch_id').notNull(),
    rowNo: integer('row_no').notNull(),
    status: text('status', { enum: ['new', 'existing', 'error'] }).notNull(),
    cells: jsonb('cells').$type<Record<string, string>>().notNull(),
    record: jsonb('record').$type<Record<string, unknown>>(),
    errors: jsonb('errors').$type<ImportRowProblem[]>().notNull().default([]),
    notes: jsonb('notes').$type<string[]>().notNull().default([]),
    matchId: uuid('match_id'),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.batchId, t.rowNo] })],
)

export const importRecords = pgTable('import_records', {
  schoolId: uuid('school_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  rowNo: integer('row_no').notNull(),
  entityTable: text('entity_table').notNull(),
  entityId: uuid('entity_id').notNull(),
  relatedId: uuid('related_id'),
})

export const importsSchema = { importBatches, importRows, importRecords }
