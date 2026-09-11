import { useEffect, useState } from 'react'
import { KeyRound, MailPlus, Send } from 'lucide-react'
import { formatDate, formatDateTime, parseISODate } from '@/lib/format'
import { getAppUsers, LOGIN_ROLE_LABEL, TODAY_ISO, type AppUserRow, type LoginRole } from '@/mock'
import { useDataStore } from '@/store'
import { Avatar, ConfirmDialog, DataTable, EmptyState, FilterBar, SidePanel, StatusPill, toast, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EMAIL_RE, Field, SectionHeading } from './shared'

const ROLES = Object.keys(LOGIN_ROLE_LABEL) as LoginRole[]
const STATUS = {
  active: { variant: 'good', label: 'Active' },
  invited: { variant: 'warn', label: 'Invited' },
  disabled: { variant: 'neutral', label: 'Disabled' },
  none: { variant: 'neutral', label: 'No login' },
} as const

interface InviteForm {
  name: string
  email: string
  role: LoginRole
  staffId?: string
}

const FILTERS: FilterDef[] = [
  { type: 'search', id: 'q', placeholder: 'Search name or email' },
  { type: 'select', id: 'role', label: 'Role', options: [...ROLES.map((r) => ({ value: r, label: LOGIN_ROLE_LABEL[r] })), { value: 'none', label: 'No login' }] },
  {
    type: 'select',
    id: 'status',
    label: 'Status',
    options: (Object.keys(STATUS) as (keyof typeof STATUS)[]).map((s) => ({ value: s, label: STATUS[s].label })),
  },
]

/** Staff logins: role, status, last active; invite, change role, reset password (all mocked). */
export function UsersSection() {
  const users = getAppUsers()
  const setUserRole = useDataStore((s) => s.setUserRole)
  const resetUserPassword = useDataStore((s) => s.resetUserPassword)
  const inviteUser = useDataStore((s) => s.inviteUser)
  const logAudit = useDataStore((s) => s.logAudit)
  const [values, setValues] = useState<FilterValues>({})
  const [invite, setInvite] = useState<InviteForm | null>(null)
  const [resetFor, setResetFor] = useState<AppUserRow | null>(null)

  const q = typeof values.q === 'string' ? values.q.trim().toLowerCase() : ''
  const rows = users.filter(
    (u) =>
      (!q || u.name.toLowerCase().includes(q) || u.email.includes(q)) &&
      (!values.role || (values.role === 'none' ? !u.role : u.role === values.role)) &&
      (!values.status || u.status === values.status),
  )
  const count = (s: AppUserRow['status']) => users.filter((u) => u.status === s).length

  const columns: Column<AppUserRow>[] = [
    {
      id: 'name',
      header: 'Name',
      accessor: (u) => u.name,
      sortable: true,
      hideable: false,
      cell: (u) => (
        <span className="flex items-center gap-2.5">
          <Avatar name={u.name} size="sm" />
          <span className="min-w-0">
            <span className="block font-semibold text-ink">{u.name}</span>
            <span className="block text-xs text-ink3">{u.designation ?? 'Not on the staff list'}</span>
          </span>
        </span>
      ),
    },
    { id: 'email', header: 'Email', accessor: (u) => u.email, sortable: true },
    {
      id: 'role',
      header: 'Login role',
      accessor: (u) => (u.role ? LOGIN_ROLE_LABEL[u.role] : ''),
      sortable: true,
      cell: (u) =>
        u.loginId && u.role ? (
          <Select
            value={u.role}
            onValueChange={(v) => {
              setUserRole(u.loginId!, v as LoginRole)
              toast.success('Role changed', { description: `${u.name} is now ${LOGIN_ROLE_LABEL[v as LoginRole]}` })
            }}
          >
            <SelectTrigger size="sm" className="w-44 bg-paper" aria-label={`Login role for ${u.name}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROLES.map((r) => (
                <SelectItem key={r} value={r}>
                  {LOGIN_ROLE_LABEL[r]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
    {
      id: 'status',
      header: 'Status',
      accessor: (u) => u.status,
      sortable: true,
      cell: (u) => (
        <StatusPill variant={STATUS[u.status].variant} size="sm">
          {STATUS[u.status].label}
        </StatusPill>
      ),
    },
    {
      id: 'last',
      header: 'Last active',
      accessor: (u) => u.lastActive ?? '',
      sortable: true,
      cell: (u) =>
        u.lastActive ? (
          formatDateTime(u.lastActive, TODAY_ISO)
        ) : u.invitedOn ? (
          <span className="text-ink3">Invited {formatDate(parseISODate(u.invitedOn))}</span>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
    {
      id: 'actions',
      header: '',
      align: 'right',
      hideable: false,
      cell: (u) =>
        u.status === 'none' ? (
          <Button size="sm" variant="outline" onClick={() => setInvite({ name: u.name, email: u.email, role: 'teacher', staffId: u.staffId })}>
            <MailPlus />
            Invite
          </Button>
        ) : u.status === 'invited' ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              logAudit({ area: 'Users', action: 'Invite sent again', entity: u.name, after: u.email })
              toast.success('Invite sent again', { description: u.email })
            }}
          >
            <Send />
            Resend invite
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setResetFor(u)}>
            <KeyRound />
            Reset password
          </Button>
        ),
    },
  ]

  return (
    <>
      <SectionHeading
        title="Users"
        description={`${count('active')} active logins · ${count('invited')} invited · ${count('none')} staff without a login. Parents sign in through the parent app.`}
        actions={
          <Button onClick={() => setInvite({ name: '', email: '', role: 'teacher' })}>
            <MailPlus />
            Invite user
          </Button>
        }
      />
      <DataTable
        label="Users"
        data={rows}
        columns={columns}
        getRowId={(u) => u.id}
        defaultDensity="dense"
        pageSize={15}
        toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} />}
        emptyState={<EmptyState compact title={q ? `No users match "${String(values.q).trim()}"` : 'No users match these filters'} description="Clear the filters to see every user." action={{ label: 'Clear filters', onClick: () => setValues({}) }} />}
      />
      <InvitePanel
        form={invite}
        onClose={() => setInvite(null)}
        onSend={(f) => {
          inviteUser(f)
          toast.success('Invite sent', { description: `${f.name} · ${f.email} · ${LOGIN_ROLE_LABEL[f.role]}` })
          setInvite(null)
        }}
      />
      <ConfirmDialog
        open={Boolean(resetFor)}
        onOpenChange={(o) => !o && setResetFor(null)}
        title={`Reset the password for ${resetFor?.name ?? ''}?`}
        description={`They get a link at ${resetFor?.email ?? ''} to set a new password. The current one stops working.`}
        confirmLabel="Send reset link"
        onConfirm={() => {
          if (!resetFor?.loginId) return
          resetUserPassword(resetFor.loginId)
          toast.success('Reset link sent', { description: resetFor.email })
          setResetFor(null)
        }}
      />
    </>
  )
}

function InvitePanel({ form, onClose, onSend }: { form: InviteForm | null; onClose: () => void; onSend: (f: InviteForm) => void }) {
  const [draft, setDraft] = useState<InviteForm>({ name: '', email: '', role: 'teacher' })
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (form) {
      setDraft(form)
      setTouched(false)
    }
  }, [form])

  const errors = {
    name: !draft.name.trim() ? 'Enter their name.' : '',
    email: !EMAIL_RE.test(draft.email.trim()) ? 'Enter an email address, like name@aarambhschool.in.' : '',
  }
  const linked = Boolean(form?.staffId)

  function send() {
    setTouched(true)
    if (errors.name || errors.email) return
    onSend({ ...draft, name: draft.name.trim(), email: draft.email.trim().toLowerCase() })
  }

  return (
    <SidePanel
      open={Boolean(form)}
      onOpenChange={(o) => !o && onClose()}
      title="Invite user"
      description={linked ? 'They get an email to set a password and sign in.' : 'For someone not on the staff list yet, such as a visiting counsellor or an auditor.'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={send}>
            <Send />
            Send invite
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field id="inv-name" label="Name" error={touched ? errors.name : undefined}>
          <Input id="inv-name" value={draft.name} disabled={linked} onChange={(e) => setDraft({ ...draft, name: e.target.value.slice(0, 60) })} />
        </Field>
        <Field id="inv-email" label="Email" error={touched ? errors.email : undefined}>
          <Input id="inv-email" type="email" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value.slice(0, 80) })} />
        </Field>
        <Field id="inv-role" label="Login role" hint="What they can do comes from Settings → Roles & permissions.">
          <Select value={draft.role} onValueChange={(v) => setDraft({ ...draft, role: v as LoginRole })}>
            <SelectTrigger id="inv-role" className="w-full bg-paper">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROLES.map((r) => (
                <SelectItem key={r} value={r}>
                  {LOGIN_ROLE_LABEL[r]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
    </SidePanel>
  )
}
