// The phone's side of an admissions visit (spec 2026-12-08 "Recording a visit in the app"): the camera, the location
// at the shutter, the photo's resize, and the files kept for the outbox. Kept apart from the flow so tests replace it
// (there is no phone behind Jest), as src/data/staff/pickers.ts is for homework and claims.
//
// - The camera is expo-image-picker's launchCameraAsync: there is no gallery path here, so a visit photo can never be
//   one picked from the phone.
// - Location is read once, in the foreground, with getCurrentPositionAsync at Accuracy.Highest: never watched, never in
//   the background.
// - The photo is resized to VISIT_PHOTO_MAX_EDGE_PX as a JPEG at most VISIT_PHOTO_MAX_BYTES, and moved out of the
//   cache into the app's documents (a visit can wait offline for days, and the system may clear the cache).
import * as FileSystem from 'expo-file-system'
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'
import * as ImagePicker from 'expo-image-picker'
import * as Location from 'expo-location'
import { Linking } from 'react-native'
import { VISIT_PHOTO_MAX_BYTES, VISIT_PHOTO_MAX_EDGE_PX } from '@shared/admissions-field'

/** granted; denied (may be asked again); blocked (the phone won't ask again: only Settings can turn it on). */
export type PermissionAnswer = 'granted' | 'denied' | 'blocked'

const answer = (p: { granted: boolean; canAskAgain: boolean }): PermissionAnswer => (p.granted ? 'granted' : p.canAskAgain ? 'denied' : 'blocked')

/** Foreground location only ("while using the app"). */
export async function askLocationPermission(): Promise<PermissionAnswer> {
  return answer(await Location.requestForegroundPermissionsAsync())
}

export async function askCameraPermission(): Promise<PermissionAnswer> {
  return answer(await ImagePicker.requestCameraPermissionsAsync())
}

export interface Shot {
  uri: string
  width: number
  height: number
}

/** The camera, and only the camera. Null when the person backs out without a photo. */
export async function openCamera(): Promise<Shot | null> {
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false, allowsEditing: false })
  const asset = result.canceled ? undefined : result.assets[0]
  return asset ? { uri: asset.uri, width: asset.width, height: asset.height } : null
}

export interface Fix {
  lat: number
  lng: number
  /** Metres; Infinity when the phone gave none. */
  accuracyM: number
  /** The fix's own time (ms since the epoch). */
  locationAt: number
  /** Android: the location came from a mock-location app. */
  mocked: boolean
}

/** One fresh fix, now. Null when the phone can't give one (location off, no signal). */
export async function readFix(): Promise<Fix | null> {
  try {
    const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest })
    return {
      lat: position.coords.latitude,
      lng: position.coords.longitude,
      accuracyM: position.coords.accuracy ?? Number.POSITIVE_INFINITY,
      locationAt: position.timestamp,
      mocked: position.mocked === true,
    }
  } catch {
    return null
  }
}

/** The phone's Settings for this app, where a permission the phone won't ask for again is turned on. */
export function openAppSettings(): void {
  void Linking.openSettings().catch(() => undefined)
}

/** Where visit photos wait for the outbox (the app's documents, not the cache). */
function photoDir(): FileSystem.Directory {
  const dir = new FileSystem.Directory(FileSystem.Paths.document, 'visit-photos')
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true })
  return dir
}

export interface PreparedPhoto {
  uri: string
  sizeBytes: number
}

/** The qualities tried in turn until the JPEG fits VISIT_PHOTO_MAX_BYTES. */
const QUALITIES = [0.8, 0.65, 0.5, 0.35, 0.2]

/**
 * The visit photo as it is uploaded: at most VISIT_PHOTO_MAX_EDGE_PX on its longer edge, a JPEG within
 * VISIT_PHOTO_MAX_BYTES, kept in the app's documents. The camera's own file is deleted. Throws when it can't be made
 * small enough.
 */
export async function preparePhoto(shot: Shot): Promise<PreparedPhoto> {
  const longer = Math.max(shot.width, shot.height)
  const scale = longer > VISIT_PHOTO_MAX_EDGE_PX ? VISIT_PHOTO_MAX_EDGE_PX / longer : 1
  const context = ImageManipulator.manipulate(shot.uri)
  if (scale < 1) {
    if (shot.width >= shot.height) context.resize({ width: VISIT_PHOTO_MAX_EDGE_PX })
    else context.resize({ height: VISIT_PHOTO_MAX_EDGE_PX })
  }
  const image = await context.renderAsync()
  try {
    for (const compress of QUALITIES) {
      const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress })
      const file = new FileSystem.File(saved.uri)
      if (file.size <= VISIT_PHOTO_MAX_BYTES) {
        const kept = new FileSystem.File(photoDir(), `${Date.now()}-${Math.round(Math.random() * 1e9)}.jpg`)
        file.move(kept)
        deletePhoto(shot.uri)
        return { uri: kept.uri, sizeBytes: kept.size }
      }
      deletePhoto(saved.uri)
    }
  } finally {
    image.release()
    context.release()
  }
  throw new Error('The visit photo could not be made small enough.')
}

/** Deletes a photo file; nothing happens when it is already gone. */
export function deletePhoto(uri: string): void {
  try {
    const file = new FileSystem.File(uri)
    if (file.exists) file.delete()
  } catch {
    // Already gone, or not ours to delete: nothing to do.
  }
}

/** Whether the photo file is still on the phone. */
export function photoExists(uri: string): boolean {
  try {
    return new FileSystem.File(uri).exists
  } catch {
    return false
  }
}

/** Every visit photo kept on the phone (to delete the ones no visit names any more). */
export function keptPhotos(): string[] {
  try {
    return photoDir()
      .list()
      .filter((entry) => entry instanceof FileSystem.File)
      .map((entry) => entry.uri)
  } catch {
    return []
  }
}

/** A camera file older than this in the picker's cache is a leftover (no homework or claim upload is still using it). */
const LEFTOVER_AGE_MS = 60 * 60_000

/**
 * Camera files left behind by a visit flow the system killed while the camera was open (common on low-memory Android
 * phones): the picker's pending result, and old files in its cache folder. Full-size photos of a child: deleted.
 */
export async function cameraLeftovers(now: number = Date.now()): Promise<string[]> {
  const found = new Set<string>()
  try {
    const pending = await ImagePicker.getPendingResultAsync()
    if (pending && 'assets' in pending && !pending.canceled) for (const asset of pending.assets) found.add(asset.uri)
  } catch {
    // Nothing pending (or not on this platform).
  }
  try {
    const dir = new FileSystem.Directory(FileSystem.Paths.cache, 'ImagePicker')
    if (dir.exists) {
      for (const entry of dir.list()) {
        if (!(entry instanceof FileSystem.File)) continue
        const at = entry.lastModified
        if (typeof at === 'number' && now - at > LEFTOVER_AGE_MS) found.add(entry.uri)
      }
    }
  } catch {
    // The cache can't be listed: nothing to delete.
  }
  return [...found]
}

/** The photo's bytes, as the upload's fetch takes them (React Native's fetch reads a local uri as a Blob). */
export async function readPhotoBody(uri: string): Promise<Blob> {
  return (await fetch(uri)).blob()
}
