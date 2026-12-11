import { useState } from 'react'
import { Pencil, Send } from 'lucide-react'
import { getTemplates, type MessageTemplate, type TemplateLang } from '@/mock'
import { useLiveData } from '@/store'
import { useCommsActions } from '@/data/comms/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { SidePanel, Tabs, TabsContent, TabsList, TabsTrigger, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Field } from '../students/studentsUi'
import { LANGS } from './commsUi'

const varsIn = (text: string) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))

/** Templates: cards for the school's standard messages, each in English, Hindi, Kannada and Telugu. Edit in a panel or use in Compose. */
export function TemplatesTab({ onUse }: { onUse: (templateId: string) => void }) {
  useLiveData()
  const templates = getTemplates()
  const [editingId, setEditingId] = useState<string | null>(null)
  const editing = templates.find((t) => t.id === editingId)

  return (
    <>
      <p className="mb-4 text-sm text-ink3">Every template has English, Hindi, Kannada and Telugu versions. Parents get the language they chose in the app.</p>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {templates.map((t) => (
          <article key={t.id} aria-label={t.name} className="flex flex-col rounded-card bg-paper p-5 ring-1 ring-line ring-inset">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="font-bold text-ink">{t.name}</h3>
                <p className="mt-0.5 text-xs text-ink3">{t.use}</p>
              </div>
              <span className="flex shrink-0 gap-1">
                {LANGS.map((l) => (
                  <span key={l.id} title={l.name} className="rounded-sm bg-paper2 px-1.5 py-0.5 text-[11px] font-bold text-ink2">
                    {l.label}
                  </span>
                ))}
              </span>
            </div>
            <p className="mt-3 line-clamp-4 flex-1 text-sm text-ink2">{t.bodies.en}</p>
            <div className="mt-3 flex flex-wrap gap-1">
              {t.variables.map((v) => (
                <span key={v} className="rounded-full bg-com-tint px-2 py-0.5 font-mono text-[11px] font-semibold text-com">
                  {`{${v}}`}
                </span>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => setEditingId(t.id)}>
                <Pencil />
                Edit
              </Button>
              <Button variant="ghost" size="sm" onClick={() => onUse(t.id)}>
                <Send />
                Use in a circular
              </Button>
            </div>
          </article>
        ))}
      </div>
      {editing && <TemplatePanel key={editing.id} template={editing} open onOpenChange={(o) => !o && setEditingId(null)} />}
    </>
  )
}

function TemplatePanel({ template, open, onOpenChange }: { template: MessageTemplate; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { saveTemplate } = useCommsActions()
  const [saving, setSaving] = useState(false)
  const [title, setTitle] = useState(template.title)
  // `te ?? ''`: a server from before Telugu sends no Telugu body.
  const [bodies, setBodies] = useState({ ...template.bodies, te: template.bodies.te ?? '' })
  // A template that has no Telugu yet (one the school changed before Telugu came) can be saved without it.
  const teOptional = !template.bodies.te
  const [lang, setLang] = useState<TemplateLang>('en')
  const [tried, setTried] = useState(false)

  const enVars = varsIn(bodies.en)
  const problems = Object.fromEntries(
    LANGS.map((l) => {
      const text = bodies[l.id]
      if (l.id === 'te' && teOptional && !text.trim()) return [l.id, '']
      if (!text.trim()) return [l.id, `Write the ${l.name} message.`]
      const missing = [...enVars].filter((v) => !varsIn(text).has(v))
      return [l.id, missing.length ? `The ${l.name} message is missing ${missing.map((v) => `{${v}}`).join(', ')}.` : '']
    }),
  ) as Record<TemplateLang, string>
  const titleError = title.trim() ? '' : 'Add a title.'

  async function save() {
    setTried(true)
    const first = LANGS.find((l) => problems[l.id])
    if (titleError || first) {
      if (first) setLang(first.id)
      return
    }
    setSaving(true)
    try {
      await saveTemplate(template.id, { title: title.trim(), bodies: { en: bodies.en.trim(), hi: bodies.hi.trim(), kn: bodies.kn.trim(), te: bodies.te.trim() } })
      onOpenChange(false)
      toast.success('Template saved', { description: template.name })
    } catch (error) {
      toast.error("Couldn't save the template", { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title={`Edit ${template.name}`}
      description={template.use}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            Save template
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label="Title" htmlFor="tpl-title" error={tried ? titleError : ''}>
          <Input id="tpl-title" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <div>
          <p className="mb-1 text-sm font-medium text-ink2">Message</p>
          <Tabs value={lang} onValueChange={(v) => setLang(v as TemplateLang)}>
            <TabsList>
              {LANGS.map((l) => (
                <TabsTrigger key={l.id} value={l.id}>
                  {l.name}
                </TabsTrigger>
              ))}
            </TabsList>
            {LANGS.map((l) => (
              <TabsContent key={l.id} value={l.id}>
                <Textarea
                  lang={l.id}
                  aria-label={`${l.name} message`}
                  rows={7}
                  value={bodies[l.id]}
                  onChange={(e) => setBodies((b) => ({ ...b, [l.id]: e.target.value }))}
                  aria-invalid={(tried && Boolean(problems[l.id])) || undefined}
                />
                {tried && problems[l.id] ? (
                  <p className="mt-1.5 text-xs font-medium text-bad">{problems[l.id]}</p>
                ) : (
                  <p className="mt-1.5 text-xs text-ink3">Keep the variables in braces; each family's details are filled in when it's sent.</p>
                )}
              </TabsContent>
            ))}
          </Tabs>
        </div>
        <div>
          <p className="mb-2 text-sm font-medium text-ink2">Variables</p>
          <div className="flex flex-wrap gap-1.5">
            {[...enVars].map((v) => (
              <span key={v} className="rounded-full bg-com-tint px-2.5 py-0.5 font-mono text-xs font-semibold text-com">
                {`{${v}}`}
              </span>
            ))}
          </div>
        </div>
      </div>
    </SidePanel>
  )
}
