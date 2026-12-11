// Locale registry (Prompt 31). English is the source of truth; Hindi, Kannada and Telugu follow its keys.
// Each namespace is one file per language, owned by the screens listed in its English file.
import type { Translation } from './types'
import enCommon from './en/common'
import enShell from './en/shell'
import enUi from './en/ui'
import enParentCore from './en/parentCore'
import enParentLearn from './en/parentLearn'
import enParentInbox from './en/parentInbox'
import enTeacher from './en/teacher'
import enMarks from './en/marks'
import enStudents from './en/students'
import enMe from './en/me'
import enPrincipal from './en/principal'
import enPrint from './en/print'
import enAuth from './en/auth'
import enHelp from './en/help'
import enPrivacy from './en/privacy'
import enNative from './en/native'
import hiCommon from './hi/common'
import hiShell from './hi/shell'
import hiUi from './hi/ui'
import hiParentCore from './hi/parentCore'
import hiParentLearn from './hi/parentLearn'
import hiParentInbox from './hi/parentInbox'
import hiTeacher from './hi/teacher'
import hiMarks from './hi/marks'
import hiStudents from './hi/students'
import hiMe from './hi/me'
import hiPrincipal from './hi/principal'
import hiPrint from './hi/print'
import hiAuth from './hi/auth'
import hiHelp from './hi/help'
import hiPrivacy from './hi/privacy'
import hiNative from './hi/native'
import knCommon from './kn/common'
import knShell from './kn/shell'
import knUi from './kn/ui'
import knParentCore from './kn/parentCore'
import knParentLearn from './kn/parentLearn'
import knParentInbox from './kn/parentInbox'
import knTeacher from './kn/teacher'
import knMarks from './kn/marks'
import knStudents from './kn/students'
import knMe from './kn/me'
import knPrincipal from './kn/principal'
import knPrint from './kn/print'
import knAuth from './kn/auth'
import knHelp from './kn/help'
import knPrivacy from './kn/privacy'
import knNative from './kn/native'
import teCommon from './te/common'
import teShell from './te/shell'
import teUi from './te/ui'
import teParentCore from './te/parentCore'
import teParentLearn from './te/parentLearn'
import teParentInbox from './te/parentInbox'
import teTeacher from './te/teacher'
import teMarks from './te/marks'
import teStudents from './te/students'
import teMe from './te/me'
import tePrincipal from './te/principal'
import tePrint from './te/print'
import teAuth from './te/auth'
import teHelp from './te/help'
import tePrivacy from './te/privacy'
import teNative from './te/native'

export type Lang = 'en' | 'hi' | 'kn' | 'te'

export const EN = {
  common: enCommon,
  shell: enShell,
  ui: enUi,
  parentCore: enParentCore,
  parentLearn: enParentLearn,
  parentInbox: enParentInbox,
  teacher: enTeacher,
  marks: enMarks,
  students: enStudents,
  me: enMe,
  principal: enPrincipal,
  print: enPrint,
  auth: enAuth,
  help: enHelp,
  privacy: enPrivacy,
  native: enNative,
}

export type Namespace = keyof typeof EN

export type Locale = { [N in Namespace]: Translation<(typeof EN)[N]> }

const HI: Locale = {
  common: hiCommon,
  shell: hiShell,
  ui: hiUi,
  parentCore: hiParentCore,
  parentLearn: hiParentLearn,
  parentInbox: hiParentInbox,
  teacher: hiTeacher,
  marks: hiMarks,
  students: hiStudents,
  me: hiMe,
  principal: hiPrincipal,
  print: hiPrint,
  auth: hiAuth,
  help: hiHelp,
  privacy: hiPrivacy,
  native: hiNative,
}

const KN: Locale = {
  common: knCommon,
  shell: knShell,
  ui: knUi,
  parentCore: knParentCore,
  parentLearn: knParentLearn,
  parentInbox: knParentInbox,
  teacher: knTeacher,
  marks: knMarks,
  students: knStudents,
  me: knMe,
  principal: knPrincipal,
  print: knPrint,
  auth: knAuth,
  help: knHelp,
  privacy: knPrivacy,
  native: knNative,
}

const TE: Locale = {
  common: teCommon,
  shell: teShell,
  ui: teUi,
  parentCore: teParentCore,
  parentLearn: teParentLearn,
  parentInbox: teParentInbox,
  teacher: teTeacher,
  marks: teMarks,
  students: teStudents,
  me: teMe,
  principal: tePrincipal,
  print: tePrint,
  auth: teAuth,
  help: teHelp,
  privacy: tePrivacy,
  native: teNative,
}

export const LOCALES: Record<Lang, Locale> = { en: EN, hi: HI, kn: KN, te: TE }
