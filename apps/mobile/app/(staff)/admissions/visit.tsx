import { useLocalSearchParams } from 'expo-router'
import { VisitFlow } from '../../../src/components/admissions/VisitFlow'

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// Record a visit: for a family (?leadId=) or a new one. The flow is src/components/admissions/VisitFlow.tsx.
export default function AdmissionsVisit() {
  const params = useLocalSearchParams<{ leadId?: string | string[] }>()
  return <VisitFlow leadId={one(params.leadId) ?? null} />
}
