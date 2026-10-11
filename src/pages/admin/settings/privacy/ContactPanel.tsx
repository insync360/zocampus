import { useEffect, useState } from 'react'
import { RESPONSE_TARGET_RANGE, type PrivacySettings } from '@shared/privacy'
import { privacyApi } from '@/lib/privacyApi'
import { EmptyState, Skeleton, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { EMAIL_RE, Field, Panel } from '../shared'
import { message, useLoad } from './privacyUi'

/** The grievance officer parents and staff see in Help, and the school's own target for answering a request. */
export function ContactPanel() {
  const { data, error, reload, set } = useLoad<PrivacySettings>(privacyApi.settings)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [days, setDays] = useState('30')
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!data) return
    setName(data.officer?.name ?? '')
    setEmail(data.officer?.email ?? '')
    setPhone(data.officer?.phone ?? '')
    setDays(String(data.responseTargetDays))
  }, [data])

  if (error && !data) return <EmptyState title="The settings could not be loaded" description={error} action={{ label: 'Try again', onClick: reload }} />
  if (!data) return <Skeleton className="h-64 w-full" />

  const target = Number(days)
  const problems = {
    name: name.trim() || (!email.trim() && !phone.trim()) ? '' : 'Enter the officer’s name.',
    email: !email.trim() || EMAIL_RE.test(email.trim()) ? '' : 'Enter an email address like name@school.in.',
    phone: !phone.trim() || /^\+[1-9][0-9]{7,14}$/.test(phone.trim()) ? '' : 'Enter the phone with its country code, like +919876543210.',
    contact: name.trim() && !email.trim() && !phone.trim() ? 'Give parents a way to reach the officer: an email or a phone.' : '',
    days:
      Number.isInteger(target) && target >= RESPONSE_TARGET_RANGE.min && target <= RESPONSE_TARGET_RANGE.max
        ? ''
        : `Enter a whole number of days from ${RESPONSE_TARGET_RANGE.min} to ${RESPONSE_TARGET_RANGE.max}.`,
  }

  const save = async () => {
    setTried(true)
    if (Object.values(problems).some(Boolean)) return
    setBusy(true)
    try {
      const saved = await privacyApi.saveSettings({
        officer: name.trim() ? { name: name.trim(), email: email.trim() || null, phone: phone.trim() || null } : null,
        responseTargetDays: target,
      })
      set(saved)
      toast.success('Privacy settings saved')
    } catch (e) {
      toast.error(message(e, 'The settings could not be saved. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Panel
        title="Grievance officer"
        description="The person parents and staff contact about personal information. Shown in Help and on each parent’s “My data”."
      >
        <div className="space-y-4">
          <Field id="officer-name" label="Name" error={tried ? problems.name : ''}>
            <Input id="officer-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field id="officer-email" label="Email" error={tried ? problems.email || problems.contact : ''}>
            <Input id="officer-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field id="officer-phone" label="Phone" hint="With the country code, like +919876543210." error={tried ? problems.phone : ''}>
            <Input id="officer-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
        </div>
      </Panel>
      <Panel
        title="Time to answer a request"
        description="The school’s own target, shown to parents as a target. It is not a legal time limit: ask the school’s lawyer what the law requires."
      >
        <Field id="target-days" label="Answer within (days)" error={tried ? problems.days : ''}>
          <Input id="target-days" inputMode="numeric" className="max-w-32" value={days} onChange={(e) => setDays(e.target.value)} />
        </Field>
        <p className="mt-3 text-xs text-ink3">A new request gets its due date from this number on the day it is raised. Requests already open keep theirs.</p>
      </Panel>
      <div className="lg:col-span-2">
        <Button onClick={save} disabled={busy}>
          Save privacy settings
        </Button>
      </div>
    </div>
  )
}
