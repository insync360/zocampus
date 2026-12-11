import { useNavigate } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { DLT_TEMPLATES } from '@/mock'
import { useDataStore, useSession, type UiLanguage } from '@/store'
import { StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Field, Panel, SectionHeading, type SectionProps } from './shared'

const UI_LANGUAGES: { value: UiLanguage; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'hi', label: 'हिन्दी (Hindi)' },
  { value: 'kn', label: 'ಕನ್ನಡ (Kannada)' },
  { value: 'te', label: 'తెలుగు (Telugu)' },
]

/** Message templates (they live in Communication) and the school's languages. */
export function TemplatesSection({ onNavigate }: SectionProps) {
  const navigate = useNavigate()
  const languages = useDataStore((s) => s.schoolProfile.languages)
  const parentLanguage = useDataStore((s) => s.setupDraft.parentLanguage)
  const updateSetupDraft = useDataStore((s) => s.updateSetupDraft)
  const logAudit = useDataStore((s) => s.logAudit)
  const language = useSession((s) => s.language)
  const setLanguage = useSession((s) => s.setLanguage)
  const approved = DLT_TEMPLATES.filter((t) => t.status === 'approved').length

  return (
    <>
      <SectionHeading title="Templates & languages" description="Message wording lives in Communication. Languages decide what parents can choose." />
      <div className="flex flex-col gap-4">
        <Panel title="Message templates" description="Absence alerts, fee reminders, PTM invitations and circular templates are edited in Communication → Templates.">
          <p className="text-sm text-ink2">
            {DLT_TEMPLATES.length} SMS templates are registered on DLT ({approved} approved). WhatsApp and app messages use the same wording.
          </p>
          <Button variant="outline" className="mt-3" onClick={() => navigate('/admin/communication?tab=templates')}>
            Open Communication → Templates
            <ArrowRight />
          </Button>
        </Panel>

        <Panel title="Languages">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-ink2">Offered:</span>
            {languages.map((l) => (
              <StatusPill key={l} variant="neutral" size="sm">
                {l}
              </StatusPill>
            ))}
            <Button variant="link" size="sm" onClick={() => onNavigate('profile')}>
              Change in School profile
            </Button>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-4">
            <Field id="tl-parent" label="Parents' message language" hint="The default for new parents; each parent can change it in the app.">
              <Select
                value={languages.includes(parentLanguage) ? parentLanguage : languages[0]}
                onValueChange={(v) => {
                  updateSetupDraft({ parentLanguage: v })
                  logAudit({ area: 'Templates & languages', action: 'Language changed', entity: "Parents' message language", before: parentLanguage, after: v })
                  toast.success('Language saved', { description: `New parents get messages in ${v}` })
                }}
              >
                <SelectTrigger id="tl-parent" className="w-full bg-paper">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {languages.map((l) => (
                    <SelectItem key={l} value={l}>
                      {l}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field
              id="tl-ui"
              label="Your app language"
              hint="Remembered for your account, the same setting as the user menu. It applies to the parent and staff portals; the console stays in English for now."
            >
              <Select
                value={language}
                onValueChange={(v) => {
                  setLanguage(v as UiLanguage)
                  toast.success('App language saved', { description: `${UI_LANGUAGES.find((l) => l.value === v)?.label} · parent and staff portals` })
                }}
              >
                <SelectTrigger id="tl-ui" className="w-full bg-paper">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {UI_LANGUAGES.map((l) => (
                    <SelectItem key={l.value} value={l.value}>
                      {l.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
        </Panel>
      </div>
    </>
  )
}
