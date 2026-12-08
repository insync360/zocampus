// Recording an admissions visit (spec 2026-12-08 "Recording a visit in the app", decisions 6 and 8):
//   1. the family: name, class, parent and phone (prefilled for an existing lead; the phone must be an Indian mobile);
//   2. consent: the v1 text in the app's language, read to the parent; "Parent agreed" or "Parent said no to the photo";
//   3. agreed: the camera (camera only, never the gallery), then the location at once; said no: the location only;
//   4. a fix worse than 100 m or older than 2 minutes at the shutter, or no fix, asks to turn location on or step
//      outside, with Try again; a refused permission explains, and opens Settings when the phone won't ask again. A
//      visit is never saved without a fix;
//   5. the photo is resized (≤ 1600 px, ≤ 1 MB JPEG);
//   6. the outcome, a note and the next follow-up, then Save: one outbox item (ttlMs null) with the photo file and the
//      VisitInput. It is sent from the outbox (src/data/staff/visitOutbox.ts).
// Leaving before Save (Back, or the screen unmounting) deletes the photo: nothing is half-saved. If the app is killed
// instead, the Admissions tab sweeps the orphaned file on its next open (sweepVisitPhotos).
import { router, type Href } from 'expo-router'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import {
  fixProblem,
  LEAD_AREA_MAX,
  LEAD_CLASS_MAX,
  LEAD_NAME_MAX,
  normaliseIndianMobile,
  VISIT_NOTE_MAX,
  VISIT_OUTCOMES,
  type FixProblem,
  type VisitLeadInput,
  type VisitOutcome,
} from '@shared/admissions-field'
import { newIdempotencyKey } from '@shared/api/client'
import { useToday } from '../../data/inbox'
import { holdPhoto, isReadOnlyLead, releasePhoto, saveVisit, useLead } from '../../data/staff/admissions'
import * as device from '../../data/staff/visitDevice'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors, radii } from '../../theme'
import { Button, Card, Screen, Text, TextField, useToast } from '../../ui'
import { DateField, isoToPickerDate, pickerDateToIso } from '../DateField'
import { BackRow } from '../inbox/bits'
import { Loadable } from '../Loadable'
import { ChipRow } from '../staff/ChipRow'

type Step =
  | { kind: 'family' }
  | { kind: 'consent' }
  | { kind: 'busy' }
  | { kind: 'permission'; what: 'location' | 'camera'; blocked: boolean }
  | { kind: 'fix'; problem: FixProblem }
  | { kind: 'photoFailed' }
  | { kind: 'outcome' }

interface Family {
  childName: string
  classApplying: string
  parentName: string
  phone: string
  area: string
}

const EMPTY: Family = { childName: '', classApplying: '', parentName: '', phone: '', area: '' }

const addDays = (iso: string, days: number) => {
  const d = isoToPickerDate(iso)
  d.setDate(d.getDate() + days)
  return pickerDateToIso(d)
}

export function VisitFlow({ leadId }: { leadId: string | null }) {
  const lead = useLead(leadId)
  const back = () => (router.canGoBack() ? router.back() : router.replace('/(staff)/admissions' as Href))
  if (leadId && !lead.data) {
    return (
      <Screen>
        <BackRow onBack={back} />
        <Loadable status={lead.status} error={lead.error} retry={() => void lead.refetch()}>
          {null}
        </Loadable>
      </Screen>
    )
  }
  const d = lead.data
  // Someone else's family comes without its phone or parent: the person asks the parent they are meeting.
  const initial: Family = !d
    ? EMPTY
    : isReadOnlyLead(d)
      ? { ...EMPTY, childName: d.childName, classApplying: d.classApplying }
      : { childName: d.childName, classApplying: d.classApplying, parentName: d.parentName, phone: d.phone, area: d.area ?? '' }
  return <Flow leadId={leadId} initial={initial} onDone={back} />
}

function Flow({ leadId, initial, onDone }: { leadId: string | null; initial: Family; onDone: () => void }) {
  const n = useT('native')
  const lang = usePrefs((s) => s.language)
  const toast = useToast()
  const today = useToday()
  const [step, setStep] = useState<Step>({ kind: 'family' })
  const [family, setFamily] = useState<Family>(initial)
  const [errors, setErrors] = useState<Partial<Record<keyof Family | 'consentName' | 'outcome', string>>>({})
  const [consentName, setConsentName] = useState(initial.parentName)
  const [outcome, setOutcome] = useState<VisitOutcome | 'none'>('none')
  const [note, setNote] = useState('')
  const [followUp, setFollowUp] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  // What the flow holds between steps. A ref, so the unmount cleanup sees the latest.
  const held = useRef<{
    agreed: boolean
    raw: device.Shot | null
    photo: device.PreparedPhoto | null
    shutterAt: number
    fix: device.Fix | null
    saved: boolean
    alive: boolean
  }>({ agreed: false, raw: null, photo: null, shutterAt: 0, fix: null, saved: false, alive: true })
  const clientId = useRef(newIdempotencyKey())

  const dropPhotos = () => {
    const h = held.current
    for (const uri of [h.raw?.uri, h.photo?.uri]) {
      if (!uri) continue
      device.deletePhoto(uri)
      releasePhoto(uri)
    }
    h.raw = null
    h.photo = null
  }

  // Leaving before Save: the photo goes with the screen (Review Focus 3).
  useEffect(() => {
    const h = held.current
    h.alive = true
    return () => {
      h.alive = false
      if (!h.saved) dropPhotos()
    }
    // dropPhotos reads the ref only: this runs once, on mount and unmount.
  }, [])

  const set = (key: keyof Family) => (value: string) => setFamily((f) => ({ ...f, [key]: value }))

  function checkFamily(): boolean {
    const e: typeof errors = {}
    for (const key of ['childName', 'classApplying', 'parentName'] as const) if (!family[key].trim()) e[key] = n('admissions.required')
    if (!normaliseIndianMobile(family.phone)) e.phone = n('admissions.phoneInvalid')
    setErrors(e)
    return Object.keys(e).length === 0
  }

  /** The family as the visit names it: the lead's id when there is one, the phone as +91XXXXXXXXXX. */
  function leadInput(): VisitLeadInput {
    return {
      ...(leadId ? { id: leadId } : {}),
      childName: family.childName.trim(),
      classApplying: family.classApplying.trim(),
      parentName: family.parentName.trim(),
      phone: normaliseIndianMobile(family.phone) ?? family.phone,
      ...(family.area.trim() ? { area: family.area.trim() } : {}),
    }
  }

  /** Consent given or refused: the location permission, the camera if agreed, then the location at the shutter. */
  async function start(agreed: boolean) {
    const h = held.current
    if (agreed && !consentName.trim()) return setErrors({ consentName: n('admissions.required') })
    setErrors({})
    h.agreed = agreed
    setStep({ kind: 'busy' })
    const location = await device.askLocationPermission()
    if (!h.alive) return
    if (location !== 'granted') return setStep({ kind: 'permission', what: 'location', blocked: location === 'blocked' })
    if (agreed) {
      const camera = await device.askCameraPermission()
      if (!h.alive) return
      if (camera !== 'granted') return setStep({ kind: 'permission', what: 'camera', blocked: camera === 'blocked' })
      const shot = await device.openCamera()
      if (!h.alive) {
        if (shot) device.deletePhoto(shot.uri)
        return
      }
      if (!shot) return setStep({ kind: 'consent' })
      holdPhoto(shot.uri)
      h.raw = shot
    }
    h.shutterAt = Date.now()
    await locate()
  }

  /** The location now, checked against the shutter; then the photo's resize, then the outcome. */
  async function locate() {
    const h = held.current
    setStep({ kind: 'busy' })
    const fix = await device.readFix()
    if (!h.alive) return
    const problem = fixProblem(fix ? { accuracyM: fix.accuracyM, locationAt: fix.locationAt } : null, h.shutterAt)
    if (problem) return setStep({ kind: 'fix', problem })
    h.fix = fix
    if (h.raw) {
      const raw = h.raw
      try {
        const photo = await device.preparePhoto(raw)
        holdPhoto(photo.uri)
        if (!h.alive) {
          device.deletePhoto(photo.uri)
          releasePhoto(photo.uri)
          return
        }
        h.photo = photo
        h.raw = null
        releasePhoto(raw.uri)
      } catch {
        if (!h.alive) return
        dropPhotos()
        return setStep({ kind: 'photoFailed' })
      }
    }
    setStep({ kind: 'outcome' })
  }

  /** "Try again" after a bad fix: read it again (a visit without a photo takes a new time with it). */
  function tryFixAgain() {
    const h = held.current
    if (!h.agreed) h.shutterAt = Date.now()
    void locate()
  }

  /** A new photo (the last one's fix came too late, or it couldn't be resized). */
  function retake() {
    dropPhotos()
    void start(true)
  }

  async function save() {
    const h = held.current
    if (outcome === 'none') return setErrors({ outcome: n('admissions.required') })
    if (!h.fix) return
    setSaving(true)
    setSaveError(null)
    try {
      await saveVisit({
        clientId: clientId.current,
        lead: leadInput(),
        consent: { given: h.agreed, parentName: h.agreed ? consentName.trim() : null, lang },
        photo: h.agreed ? h.photo : null,
        fix: h.fix,
        capturedAt: h.shutterAt,
        outcome,
        note,
        ...(followUp ? { nextFollowUp: followUp } : {}),
      })
    } catch {
      setSaving(false)
      return setSaveError(n('admissions.saveFailed'))
    }
    // The outbox owns the photo now.
    h.saved = true
    if (h.photo) releasePhoto(h.photo.uri)
    toast.show(n('admissions.visitSaved'))
    onDone()
  }

  const backFromStep = () => {
    if (step.kind === 'family') return onDone()
    if (step.kind === 'consent') return setStep({ kind: 'family' })
    // Anything after consent goes back to it, and any photo taken is let go.
    dropPhotos()
    held.current.fix = null
    setStep({ kind: 'consent' })
  }

  return (
    <Screen>
      <BackRow onBack={backFromStep} />
      <Text variant="title" accessibilityRole="header">
        {leadId ? n('admissions.recordVisit') : n('admissions.newFamily')}
      </Text>
      {step.kind === 'family' ? (
        <View style={styles.gap}>
          <TextField label={n('admissions.field.childName')} value={family.childName} onChangeText={set('childName')} maxLength={LEAD_NAME_MAX} error={errors.childName} />
          <TextField label={n('admissions.field.class')} value={family.classApplying} onChangeText={set('classApplying')} maxLength={LEAD_CLASS_MAX} error={errors.classApplying} />
          <TextField label={n('admissions.field.parentName')} value={family.parentName} onChangeText={set('parentName')} maxLength={LEAD_NAME_MAX} error={errors.parentName} />
          <TextField label={n('admissions.field.phone')} value={family.phone} onChangeText={set('phone')} keyboardType="phone-pad" autoComplete="tel" error={errors.phone} />
          <TextField label={n('admissions.field.area')} value={family.area} onChangeText={set('area')} maxLength={LEAD_AREA_MAX} />
          <Button
            label={n('admissions.continue')}
            onPress={() => {
              if (!checkFamily()) return
              if (!consentName.trim()) setConsentName(family.parentName.trim())
              setStep({ kind: 'consent' })
            }}
          />
        </View>
      ) : step.kind === 'consent' ? (
        <View style={styles.gap}>
          <Text variant="heading" accessibilityRole="header">
            {n('admissions.consentTitle')}
          </Text>
          <Text variant="label">{n('admissions.consentRead', { name: consentName.trim() || family.parentName.trim() })}</Text>
          <Card>
            <Text variant="body" testID="consent-text">
              {n('admissions.consent')}
            </Text>
          </Card>
          <TextField label={n('admissions.consentParent')} value={consentName} onChangeText={setConsentName} maxLength={LEAD_NAME_MAX} error={errors.consentName} />
          <Button label={n('admissions.agreed')} onPress={() => void start(true)} />
          <Button label={n('admissions.refusedPhoto')} tone="secondary" onPress={() => void start(false)} />
        </View>
      ) : step.kind === 'busy' ? (
        <Card>
          <Text variant="body" accessibilityRole="progressbar" accessibilityLiveRegion="polite">
            {n('admissions.capturing')}
          </Text>
        </Card>
      ) : step.kind === 'permission' ? (
        <Problem
          title={n(step.what === 'location' ? 'admissions.permissionTitle' : 'admissions.cameraTitle')}
          body={step.blocked && step.what === 'location' ? n('admissions.permissionBlocked') : n(step.what === 'location' ? 'admissions.permissionBody' : 'admissions.cameraBody')}
        >
          {step.blocked ? <Button label={n('admissions.openSettings')} onPress={device.openAppSettings} /> : null}
          <Button label={n('admissions.tryAgain')} tone={step.blocked ? 'secondary' : 'primary'} onPress={() => void start(held.current.agreed)} />
        </Problem>
      ) : step.kind === 'fix' ? (
        <Problem
          title={n('admissions.locationOffTitle')}
          body={step.problem === 'stale' && held.current.agreed ? n('admissions.staleBody') : n('admissions.locationOffBody')}
        >
          {step.problem === 'stale' && held.current.agreed ? (
            <Button label={n('admissions.retake')} onPress={retake} />
          ) : (
            <Button label={n('admissions.tryAgain')} onPress={tryFixAgain} />
          )}
        </Problem>
      ) : step.kind === 'photoFailed' ? (
        <Problem title={n('admissions.photoFailed')} body="">
          <Button label={n('admissions.retake')} onPress={retake} />
        </Problem>
      ) : (
        <View style={styles.gap}>
          <Card>
            <Text variant="body">{held.current.agreed ? n('admissions.photoTaken') : n('admissions.noPhotoTaken')}</Text>
            <Text variant="caption" tone="good">
              {n('admissions.locationOk', { m: String(Math.max(1, Math.round(held.current.fix?.accuracyM ?? 0))) })}
            </Text>
          </Card>
          <Text variant="heading" accessibilityRole="header">
            {n('admissions.outcomeTitle')}
          </Text>
          <ChipRow<VisitOutcome | 'none'>
            label={n('admissions.outcomeLabel')}
            chips={VISIT_OUTCOMES.map((o) => ({ key: o, label: n(`admissions.outcome.${o}`) }))}
            active={outcome}
            onChange={(o) => {
              setOutcome(o)
              setErrors({})
            }}
          />
          {errors.outcome ? (
            <Text variant="caption" tone="bad" accessibilityRole="alert">
              {errors.outcome}
            </Text>
          ) : null}
          <TextField label={n('admissions.noteOptional')} value={note} onChangeText={setNote} maxLength={VISIT_NOTE_MAX} />
          {followUp ? (
            <>
              <DateField label={n('admissions.followUpOptional')} value={followUp} onChange={setFollowUp} min={today} max={addDays(today, 365)} />
              <Button label={n('admissions.noFollowUp')} tone="secondary" onPress={() => setFollowUp(null)} />
            </>
          ) : (
            <Button label={`${n('admissions.followUpOptional')}: ${n('admissions.setFollowUp')}`} tone="secondary" onPress={() => setFollowUp(addDays(today, 1))} />
          )}
          {saveError ? (
            <Text variant="body" tone="bad" accessibilityRole="alert">
              {saveError}
            </Text>
          ) : null}
          <Button label={n('admissions.save')} loading={saving} onPress={() => void save()} />
        </View>
      )}
    </Screen>
  )
}

function Problem({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  return (
    <View style={styles.problem} accessibilityRole="alert">
      <Text variant="heading">{title}</Text>
      {body ? <Text variant="body">{body}</Text> : null}
      <View style={styles.gap}>{children}</View>
    </View>
  )
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  problem: { gap: 12, padding: 16, borderRadius: radii.card, borderWidth: 1, borderColor: colors.warn, backgroundColor: colors.paper },
})
