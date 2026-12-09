// "Post homework": a title, an optional description, a due date and an optional attachment (a file or a camera photo).
// The attachment is checked against the shared limits (PDF, JPG or PNG, up to 10 MB) before anything is uploaded; the post
// is ticket, then the upload, then POST /v1/homework, and needs the network.
import { useEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native'
import { addDaysISO, MAX_HOMEWORK_DESCRIPTION, MAX_HOMEWORK_TITLE } from '@shared/learning'
import {
  attachmentProblem,
  clearUploads,
  AttachmentUploadError,
  isOffline,
  newIdempotencyKey,
  usePostHomework,
  type ClassSubject,
} from '../../data/staff/class'
import { chooseFile, takePhoto, type PickedFile } from '../../data/staff/pickers'
import { useT } from '../../i18n'
import { colors, fontFamily, radii, sizes } from '../../theme'
import { Button, Sheet, Text, TextField, useRoleAccent, useToast } from '../../ui'
import { DateField } from '../DateField'

interface HomeworkComposerProps {
  visible: boolean
  onClose: () => void
  /** The subjects she teaches in this section, with the one to start on. */
  subjects: ClassSubject[]
  current: ClassSubject
  /** The school's day (an IST date). */
  today: string
  onPosted: (subjectId: string) => void
}

export function HomeworkComposer({ visible, onClose, subjects, current, today, onPosted }: HomeworkComposerProps) {
  const t = useT('teacher')
  return (
    <Sheet visible={visible} onClose={onClose} title={t('postHomework')}>
      {visible ? (
        <ComposerForm subjects={subjects} current={current} today={today} onClose={onClose} onPosted={onPosted} />
      ) : null}
    </Sheet>
  )
}

function ComposerForm({ subjects, current, today, onClose, onPosted }: Omit<HomeworkComposerProps, 'visible'>) {
  const t = useT('teacher')
  const c = useT('common')
  const accent = useRoleAccent()
  const toast = useToast()
  const post = usePostHomework()
  const [subjectId, setSubjectId] = useState(current.subjectId)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [dueDate, setDueDate] = useState(addDaysISO(today, 1))
  const [file, setFile] = useState<PickedFile | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // One Idempotency-Key per draft; a changed input after a failure is a different write, so it gets a new key.
  const key = useRef(newIdempotencyKey())
  const failed = useRef(false)
  const edited = () => {
    if (!failed.current) return
    failed.current = false
    key.current = newIdempotencyKey()
  }

  // Closing the sheet forgets any upload kept for a retry.
  useEffect(() => clearUploads, [])

  const titleError = tried && !title.trim() ? t('hw.errTitle') : null

  function accept(picked: PickedFile | 'denied' | null) {
    if (picked === 'denied') return setFileError(t('native.staff.class.cameraDenied'))
    if (!picked) return
    const problem = attachmentProblem(picked)
    if (problem) return setFileError(problem === 'size' ? t('hw.fileSize') : t('hw.fileType'))
    edited()
    setFileError(null)
    setFile(picked)
  }

  async function submit() {
    setTried(true)
    setError(null)
    if (!title.trim() || post.isPending) return
    try {
      await post.mutateAsync({
        sectionId: current.sectionId,
        subjectId,
        title,
        description,
        dueDate,
        file,
        idempotencyKey: key.current,
      })
      toast.show(t('hw.postedToast'), 'success')
      onPosted(subjectId)
      onClose()
    } catch (e) {
      failed.current = true
      if (e instanceof Error && (e.message === 'size' || e.message === 'type')) {
        setFile(null)
        setFileError(e.message === 'size' ? t('hw.fileSize') : t('hw.fileType'))
      } else if (isOffline(e)) setError(t('native.staff.class.needsNetwork'))
      else if (e instanceof AttachmentUploadError) setError(t('native.staff.class.uploadFailed'))
      else setError(t('hw.postFailed'))
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
      {subjects.length > 1 ? (
        <View style={styles.group}>
          <Text variant="label">{c('subject')}</Text>
          <View style={styles.chips}>
            {subjects.map((s) => {
              const selected = s.subjectId === subjectId
              return (
                <Pressable
                  key={s.subjectId}
                  accessibilityRole="button"
                  accessibilityLabel={s.subjectName}
                  accessibilityState={{ selected }}
                  onPress={() => {
                    edited()
                    setSubjectId(s.subjectId)
                  }}
                  style={[styles.chip, selected && { borderColor: accent }]}
                >
                  <Text variant="label" tone={selected ? 'accent' : 'ink2'} accent={accent}>
                    {s.subjectShort}
                  </Text>
                </Pressable>
              )
            })}
          </View>
        </View>
      ) : null}

      <TextField
        label={t('hw.title')}
        value={title}
        onChangeText={(v) => {
          edited()
          setTitle(v)
        }}
        maxLength={MAX_HOMEWORK_TITLE}
        error={titleError}
      />
      <View style={styles.group}>
        <Text variant="label">{`${t('hw.description')} · ${t('optional')}`}</Text>
        <TextInput
          accessibilityLabel={t('hw.description')}
          value={description}
          onChangeText={(v) => {
            edited()
            setDescription(v)
          }}
          placeholder={t('hw.descPlaceholder')}
          placeholderTextColor={colors.ink3}
          multiline
          maxLength={MAX_HOMEWORK_DESCRIPTION}
          style={[styles.multiline, { fontFamily: fontFamily.latin.regular }]}
        />
      </View>
      <DateField
        label={t('hw.dueDate')}
        value={dueDate}
        onChange={(v) => {
          edited()
          setDueDate(v)
        }}
        min={today}
        max={addDaysISO(today, 365)}
      />

      <View style={styles.group}>
        <Text variant="label">{`${t('hw.attachment')} · ${t('optional')}`}</Text>
        {file ? (
          <View style={styles.file}>
            <Text variant="body" weight="semibold" style={styles.fileName} numberOfLines={1}>
              {file.name}
            </Text>
            <Button
              tone="secondary"
              label={t('hw.remove', { name: file.name })}
              onPress={() => {
                edited()
                setFile(null)
                setFileError(null)
              }}
            />
          </View>
        ) : (
          <View style={styles.attach}>
            <View style={styles.attachButton}>
              <Button
                tone="secondary"
                label={t('native.staff.class.attachFile')}
                onPress={() => void chooseFile().then(accept)}
              />
            </View>
            <View style={styles.attachButton}>
              <Button
                tone="secondary"
                label={t('native.staff.class.attachCamera')}
                onPress={() => void takePhoto().then(accept)}
              />
            </View>
          </View>
        )}
        {fileError ? (
          <Text variant="caption" tone="bad" accessibilityRole="alert">
            {fileError}
          </Text>
        ) : null}
      </View>

      {error ? (
        <Text variant="caption" tone="bad" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      <Button label={t('hw.post')} onPress={() => void submit()} loading={post.isPending} />
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  form: { gap: 14, paddingBottom: 16 },
  group: { gap: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: sizes.control,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
  },
  multiline: {
    minHeight: 88,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.control,
    padding: 12,
    fontSize: 16,
    color: colors.ink,
    textAlignVertical: 'top',
  },
  attach: { flexDirection: 'row', gap: 10 },
  attachButton: { flex: 1 },
  file: { gap: 8 },
  fileName: { flex: 1 },
})
