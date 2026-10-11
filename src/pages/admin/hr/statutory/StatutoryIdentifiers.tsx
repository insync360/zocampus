import { useEffect, useState } from 'react'
import { IDENTIFIER_FIELDS, IDENTIFIER_FORMAT, IDENTIFIER_HINT, IDENTIFIER_LABEL, maskIdentifier, type ApiStaffIdentifiers, type IdentifierField, type IdentifiersBody } from '@shared/statutory'
import { actionErrorMessage } from '@/data/people/actions'
import { useStaffIdentifiers, useStatutoryActions } from '@/data/statutory/hooks'
import { DataTable, EmptyState, SidePanel, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const LAST4: Record<IdentifierField, 'panLast4' | 'uanLast4' | 'esiIpLast4'> = { pan: 'panLast4', uan: 'uanLast4', esiIp: 'esiIpLast4' }

/** "•••• 234F", or a pill that says it in words (never a colour alone). */
function Masked({ last4 }: { last4: string | null }) {
  return last4 ? (
    <span className="text-ink tabular-nums">{maskIdentifier(last4)}</span>
  ) : (
    <StatusPill variant="neutral" size="sm">
      Not on file
    </StatusPill>
  )
}

/**
 * Staff identifiers (Prompt 30): PAN, UAN and ESI IP number, for the payroll office. The list shows the last four
 * characters only; a full value is shown by one audited "Show", kept in this panel's state for a minute at most, and
 * a value typed here goes to the server and nowhere else.
 */
export function StatutoryIdentifiers() {
  const query = useStaffIdentifiers(true)
  const [editing, setEditing] = useState<ApiStaffIdentifiers | null>(null)
  const items = query.data?.items ?? []

  const columns: Column<ApiStaffIdentifiers>[] = [
    {
      id: 'staff',
      header: 'Staff',
      accessor: (r) => r.staff.name,
      sortable: true,
      hideable: false,
      cell: (r) => (
        <span>
          <span className="block font-semibold text-ink">{r.staff.name}</span>
          <span className="block text-xs text-ink3">{r.staff.employeeId}</span>
        </span>
      ),
    },
    ...IDENTIFIER_FIELDS.map(
      (field): Column<ApiStaffIdentifiers> => ({
        id: field,
        header: IDENTIFIER_LABEL[field],
        accessor: (r) => (r[LAST4[field]] ? 1 : 0),
        sortable: true,
        cell: (r) => <Masked last4={r[LAST4[field]]} />,
      }),
    ),
    {
      id: 'actions',
      header: '',
      align: 'right',
      hideable: false,
      cell: (r) => (
        <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>
          Edit
        </Button>
      ),
    },
  ]

  return (
    <section aria-labelledby="ids-title" className="flex flex-col gap-2">
      <h2 id="ids-title" className="text-base font-bold text-ink">
        Staff identifiers
      </h2>
      <p className="text-sm text-ink3">PAN, UAN and ESI IP number, as the files need them. Only the last four characters are shown; showing a full value is recorded in the audit log.</p>
      <DataTable
        label="Staff identifiers"
        data={items}
        columns={columns}
        getRowId={(r) => r.staff.id}
        defaultDensity="dense"
        pageSize={10}
        emptyState={<EmptyState compact module="hr" title={query.isPending ? 'Loading…' : 'No staff yet'} description="Staff appear here once they are on School OS." />}
      />
      {editing && <IdentifiersPanel key={editing.staff.id} row={items.find((i) => i.staff.id === editing.staff.id) ?? editing} onClose={() => setEditing(null)} />}
    </section>
  )
}

function IdentifiersPanel({ row, onClose }: { row: ApiStaffIdentifiers; onClose: () => void }) {
  const { saveIdentifiers, revealIdentifier } = useStatutoryActions()
  const blank = { pan: '', uan: '', esiIp: '' }
  const [form, setForm] = useState<Record<IdentifierField, string>>(blank)
  const [remove, setRemove] = useState<Record<IdentifierField, boolean>>({ pan: false, uan: false, esiIp: false })
  // A full value lives here only, until the panel closes, and for a minute at most.
  const [shown, setShown] = useState<Partial<Record<IdentifierField, string>>>({})
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  useEffect(() => {
    if (!Object.keys(shown).length) return
    const timer = window.setTimeout(() => setShown({}), 60_000)
    return () => window.clearTimeout(timer)
  }, [shown])

  const clean = (field: IdentifierField, value: string) => (field === 'pan' ? value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) : value.replace(/\D/g, '').slice(0, field === 'uan' ? 12 : 10))
  const error = (field: IdentifierField) => (form[field] && !IDENTIFIER_FORMAT[field].test(form[field]) ? `${IDENTIFIER_HINT[field]}.` : '')
  const changed = IDENTIFIER_FIELDS.some((f) => form[f] || remove[f])

  async function save() {
    setTried(true)
    if (busy || !changed || IDENTIFIER_FIELDS.some((f) => error(f))) return
    const body: IdentifiersBody = {}
    for (const f of IDENTIFIER_FIELDS) {
      if (form[f]) body[f] = form[f]
      else if (remove[f]) body[f] = null
    }
    setBusy(true)
    try {
      await saveIdentifiers(row.staff.id, body)
      setForm(blank)
      setShown({})
      toast.success('Identifiers saved', { description: row.staff.name })
      onClose()
    } catch (e) {
      toast.error('Identifiers not saved', { description: actionErrorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  async function show(field: IdentifierField) {
    if (busy) return
    setBusy(true)
    try {
      const value = await revealIdentifier(row.staff.id, field)
      setShown((s) => ({ ...s, [field]: value }))
    } catch (e) {
      toast.error(`Couldn't show the ${IDENTIFIER_LABEL[field]}`, { description: actionErrorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SidePanel
      open
      onOpenChange={(open) => {
        if (!open) {
          // Nothing typed or shown stays in memory once the panel closes.
          setForm(blank)
          setShown({})
          onClose()
        }
      }}
      title={`Identifiers · ${row.staff.name}`}
      description={`${row.staff.employeeId} · a value typed here is sealed on the server; it is never shown in a list.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || !changed} onClick={() => void save()}>
            Save identifiers
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {IDENTIFIER_FIELDS.map((field) => {
          const last4 = row[LAST4[field]]
          return (
            <div key={field} className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={`id-${field}`} className="text-ink2">
                  {IDENTIFIER_LABEL[field]}
                </Label>
                <span className="flex items-center gap-2 text-sm">
                  {shown[field] ? <span className="text-ink tabular-nums">{shown[field]}</span> : <Masked last4={last4} />}
                  {last4 &&
                    (shown[field] ? (
                      <Button variant="ghost" size="sm" onClick={() => setShown(({ [field]: _gone, ...rest }) => rest)}>
                        Hide
                      </Button>
                    ) : (
                      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void show(field)}>
                        Show
                      </Button>
                    ))}
                </span>
              </div>
              <Input
                id={`id-${field}`}
                value={form[field]}
                placeholder={last4 ? 'Type a new value to replace it' : IDENTIFIER_HINT[field]}
                inputMode={field === 'pan' ? 'text' : 'numeric'}
                autoComplete="off"
                disabled={remove[field]}
                aria-invalid={(tried && Boolean(error(field))) || undefined}
                onChange={(e) => setForm((f) => ({ ...f, [field]: clean(field, e.target.value) }))}
              />
              {tried && error(field) && <p className="text-xs font-medium text-bad">{error(field)}</p>}
              {last4 && (
                <label className="flex items-center gap-2 text-xs text-ink2">
                  <input
                    type="checkbox"
                    checked={remove[field]}
                    onChange={(e) => {
                      setRemove((r) => ({ ...r, [field]: e.target.checked }))
                      if (e.target.checked) setForm((f) => ({ ...f, [field]: '' }))
                    }}
                  />
                  Remove the {IDENTIFIER_LABEL[field]} on file
                </label>
              )}
            </div>
          )
        })}
        <p className="text-xs text-ink3">Showing a full value, and every change, is recorded in the audit log (never the value itself).</p>
      </div>
    </SidePanel>
  )
}
