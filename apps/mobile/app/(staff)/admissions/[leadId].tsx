import { useLocalSearchParams } from 'expo-router'
import { LeadDetail } from '../../../src/components/admissions/LeadDetail'

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// One family: its details, call and WhatsApp, Record visit, the field's stage moves, notes and visits.
export default function AdmissionsLead() {
  const params = useLocalSearchParams<{ leadId?: string | string[] }>()
  return <LeadDetail leadId={one(params.leadId) ?? ''} />
}
