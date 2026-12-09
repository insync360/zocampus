import * as DocumentPicker from 'expo-document-picker'
import * as ImagePicker from 'expo-image-picker'
import { useEffect, useState } from 'react'
import { Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { formatDate, formatPay, parseISODate } from '@shared/format'
import {
  addDaysIso,
  CLAIM_EXPENSE_PAST_DAYS,
  CLAIM_TYPES,
  type ApiClaim,
  type ApiMyClaims,
  type ClaimTypeKey,
} from '@shared/hr'
import type { StatusKey } from '@shared/types/status'
import {
  claimAmountPaise,
  claimDateProblem,
  claimFileProblem,
  claimReceiptUrl,
  useSubmitClaim,
  type ClaimFile,
} from '../../data/staff/me-hr'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors, radii, sizes } from '../../theme'
import { Button, Card, EmptyState, Sheet, Text, TextField, useRoleAccent, useToast } from '../../ui'
import { DateField } from '../DateField'
import { StatusPill, useFailureText } from './shared'

const TONE: Record<ApiClaim['status'], StatusKey> = {
  submitted: 'warn',
  approved: 'good',
  paid: 'good',
  rejected: 'bad',
}
const TYPE_KEY: Record<ClaimTypeKey, string> = { travel: 'claim.type.Travel', other: 'claim.type.Other' }

/** The person's claims (newest first as the API gives them) with "Open receipt", and "Submit reimbursement". */
export function ClaimsTab({ claims, today }: { claims: ApiMyClaims; today: string }) {
  const me = useT('me')
  const common = useT('common')
  const lang = usePrefs((s) => s.language)
  const toast = useToast()
  const [open, setOpen] = useState(false)

  const statusLabel = (s: ApiClaim['status']) =>
    s === 'submitted'
      ? me('claim.status.submitted')
      : s === 'approved'
        ? common('status.approved')
        : s === 'paid'
          ? me('claim.status.paid')
          : common('status.rejected')

  async function openReceipt(claim: ApiClaim) {
    try {
      await Linking.openURL(await claimReceiptUrl(claim.id))
    } catch {
      toast.show(me('claims.receiptFailed'), 'error')
    }
  }

  return (
    <View style={styles.stack}>
      <Button label={me('claims.submit')} onPress={() => setOpen(true)} />
      {claims.items.length === 0 ? (
        <EmptyState title={me('claims.empty.title')} description={me('claims.empty.desc')} />
      ) : (
        claims.items.map((c) => (
          <Card key={c.id} style={{ gap: 6 }}>
            <View style={styles.between}>
              <Text variant="body" weight="semibold">{`${c.number} · ${me(TYPE_KEY[c.type])}`}</Text>
              <StatusPill tone={TONE[c.status]} label={statusLabel(c.status)} />
            </View>
            <Text variant="heading">{formatPay(c.amountPaise / 100)}</Text>
            <Text variant="body" tone="ink2">
              {c.description}
            </Text>
            <Text variant="caption" tone="ink3">
              {formatDate(parseISODate(c.expenseDate), { lang, year: true })}
            </Text>
            {c.note ? (
              <Text variant="caption" tone="ink2">
                {me('native.staff.me.claim.rejectedNote', { note: c.note })}
              </Text>
            ) : null}
            {c.receipt ? (
              <Button
                tone="secondary"
                label={me('claims.openReceipt', { file: c.receipt.fileName })}
                onPress={() => void openReceipt(c)}
              />
            ) : null}
          </Card>
        ))
      )}
      <ClaimSheet visible={open} onClose={() => setOpen(false)} today={today} />
    </View>
  )
}

/** A photo from the camera or library, or a PDF: whichever the picker gives, as a ClaimFile (or null when cancelled). */
async function pickFile(source: 'camera' | 'library' | 'pdf'): Promise<ClaimFile | null> {
  if (source === 'pdf') {
    const r = await DocumentPicker.getDocumentAsync({
      type: ['application/pdf', 'image/jpeg', 'image/png'],
      copyToCacheDirectory: true,
    })
    const a = r.canceled ? null : r.assets[0]
    return a ? { uri: a.uri, name: a.name, mimeType: a.mimeType ?? null, size: a.size ?? null } : null
  }
  if (source === 'camera') {
    const allowed = await ImagePicker.requestCameraPermissionsAsync()
    if (!allowed.granted) return null
  }
  const options = { mediaTypes: ['images' as const], quality: 0.7 }
  const r =
    source === 'camera'
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync(options)
  const a = r.canceled ? null : r.assets[0]
  if (!a) return null
  const mimeType = a.mimeType ?? null
  return {
    uri: a.uri,
    name: a.fileName ?? `receipt-${Date.now()}.${mimeType === 'image/png' ? 'png' : 'jpg'}`,
    mimeType,
    size: a.fileSize ?? null,
  }
}

function ClaimSheet({ visible, onClose, today }: { visible: boolean; onClose: () => void; today: string }) {
  const me = useT('me')
  const accent = useRoleAccent()
  const toast = useToast()
  const failureText = useFailureText()
  const submitClaim = useSubmitClaim()
  const { renew } = submitClaim
  const [type, setType] = useState<ClaimTypeKey>('travel')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today)
  const [description, setDescription] = useState('')
  const [file, setFile] = useState<ClaimFile | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  useEffect(() => {
    if (!visible) return
    setType('travel')
    setAmount('')
    setDate(today)
    setDescription('')
    setFile(null)
    setFileError(null)
    setTried(false)
    setFailure(null)
    renew()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  function edit<T>(set: (value: T) => void) {
    return (value: T) => {
      if (failure !== null) {
        renew()
        setFailure(null)
      }
      set(value)
    }
  }

  async function pick(source: 'camera' | 'library' | 'pdf') {
    const picked = await pickFile(source)
    if (!picked) return
    // Type and size are checked here, before anything is uploaded.
    const problem = claimFileProblem(picked)
    setFileError(problem === 'type' ? me('claims.err.fileType') : problem === 'size' ? me('claims.err.fileSize') : null)
    if (problem) return
    edit(setFile)(picked)
  }

  const amountResult = claimAmountPaise(amount)
  const amountError = !tried
    ? null
    : 'problem' in amountResult
      ? amountResult.problem === 'too_big'
        ? me('native.staff.me.claim.tooBig')
        : me('claims.err.amount')
      : null
  const dateProblem = claimDateProblem(date, today)
  const dateError =
    dateProblem === 'future'
      ? me('claims.err.future')
      : dateProblem === 'too_old'
        ? me('native.staff.me.claim.err.tooOld')
        : null
  const descriptionError = tried && !description.trim() ? me('claims.err.description') : null

  async function submit() {
    setTried(true)
    if ('problem' in amountResult || dateProblem || !description.trim()) return
    const result = await submitClaim.submit({
      type,
      amountPaise: amountResult.paise,
      expenseDate: date,
      description: description.trim(),
      file,
    })
    if (!result) return
    if (result.ok) {
      onClose()
      toast.show(
        `${me('claims.toast')}. ${me('claims.toastDesc', { id: result.claim.number, amount: formatPay(result.claim.amountPaise / 100) })}`,
      )
    } else setFailure(failureText(result.failure))
  }

  return (
    <Sheet visible={visible} onClose={onClose} title={me('claims.submit')}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.stack}>
        <View style={{ gap: 8 }} accessibilityRole="radiogroup">
          <Text variant="label">{me('col.type')}</Text>
          <View style={styles.chips}>
            {CLAIM_TYPES.map((k) => {
              const on = k === type
              return (
                <Pressable
                  key={k}
                  accessibilityRole="radio"
                  accessibilityLabel={me(TYPE_KEY[k])}
                  accessibilityState={{ checked: on }}
                  onPress={() => edit(setType)(k)}
                  style={[styles.chip, on && { backgroundColor: accent, borderColor: accent }]}
                >
                  <Text variant="label" tone={on ? 'onAccent' : 'ink'}>
                    {me(TYPE_KEY[k])}
                  </Text>
                </Pressable>
              )
            })}
          </View>
        </View>
        <TextField
          label={me('claims.amount')}
          value={amount}
          onChangeText={edit((v: string) => setAmount(v.replace(/[^\d.]/g, '')))}
          keyboardType="decimal-pad"
          hint={me('claims.amountPlaceholder')}
          error={amountError}
        />
        <DateField
          label={me('claims.col.date')}
          value={date}
          onChange={edit(setDate)}
          min={addDaysIso(today, -CLAIM_EXPENSE_PAST_DAYS)}
          max={today}
          error={dateError}
        />
        <TextField
          label={me('claims.for')}
          value={description}
          onChangeText={edit(setDescription)}
          hint={me('claims.forPlaceholder')}
          error={descriptionError}
        />

        <View style={{ gap: 8 }}>
          <Text variant="label">{`${me('claims.receipt')} · ${me('claims.optional')}`}</Text>
          {file ? (
            <View style={styles.between}>
              <Text variant="body" style={{ flex: 1 }}>
                {file.name}
              </Text>
              <Button
                tone="secondary"
                label={me('claims.remove', { file: file.name })}
                onPress={() => {
                  edit(setFile)(null)
                  setFileError(null)
                }}
              />
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              <Button
                tone="secondary"
                label={me('native.staff.me.claim.takePhoto')}
                onPress={() => void pick('camera')}
              />
              <Button
                tone="secondary"
                label={me('native.staff.me.claim.choosePhoto')}
                onPress={() => void pick('library')}
              />
              <Button
                tone="secondary"
                label={me('native.staff.me.claim.chooseFile')}
                onPress={() => void pick('pdf')}
              />
              <Text variant="caption" tone="ink3">
                {me('claims.fileHint')}
              </Text>
            </View>
          )}
          {fileError ? (
            <Text variant="caption" tone="bad" accessibilityRole="alert">
              {fileError}
            </Text>
          ) : null}
        </View>

        {failure ? (
          <Text variant="body" tone="bad" accessibilityRole="alert" accessibilityLiveRegion="polite">
            {failure}
          </Text>
        ) : null}
        <Button label={me('claims.submit')} loading={submitClaim.isPending} onPress={() => void submit()} />
      </ScrollView>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  stack: { gap: 16, paddingBottom: 8 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: sizes.control,
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
})
