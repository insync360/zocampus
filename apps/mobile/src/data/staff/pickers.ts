// Picking an attachment on the phone: a file (expo-document-picker) or a camera photo (expo-image-picker), and reading
// the picked file's bytes for the upload. Kept apart from the rules so tests replace it (there is no phone behind Jest).
import * as DocumentPicker from 'expo-document-picker'
import * as ImagePicker from 'expo-image-picker'
import { HOMEWORK_ATTACHMENT_TYPES } from '@shared/learning'

export interface PickedFile {
  uri: string
  name: string
  mimeType: string | null
  /** Bytes, when the phone says (checked against the limit before anything is uploaded). */
  size: number | null
}

/** The phone's file picker, limited to the types homework takes. Null when the person cancels. */
export async function chooseFile(types: readonly string[] = HOMEWORK_ATTACHMENT_TYPES): Promise<PickedFile | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: [...types],
    copyToCacheDirectory: true,
    multiple: false,
  })
  const asset = result.canceled ? undefined : result.assets[0]
  if (!asset) return null
  return { uri: asset.uri, name: asset.name, mimeType: asset.mimeType ?? null, size: asset.size ?? null }
}

/** A photo from the camera. 'denied' when the person did not allow the camera; null when they cancel. */
export async function takePhoto(): Promise<PickedFile | 'denied' | null> {
  const permission = await ImagePicker.requestCameraPermissionsAsync()
  if (!permission.granted) return 'denied'
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8 })
  const asset = result.canceled ? undefined : result.assets[0]
  if (!asset) return null
  const name = asset.fileName ?? `photo-${Date.now()}.jpg`
  return { uri: asset.uri, name, mimeType: asset.mimeType ?? 'image/jpeg', size: asset.fileSize ?? null }
}

/** The picked file's bytes, as what the upload's fetch takes for a body. */
export async function readFileBody(uri: string): Promise<{ body: Blob; size: number }> {
  const blob = await (await fetch(uri)).blob()
  return { body: blob, size: blob.size }
}
