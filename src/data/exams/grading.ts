// The school's grading scheme on the marks screens (Prompt 25; school settings, Prompt 8): the API's in a real session
// (CBSE 8-point, ICSE A–F or the state board's), CBSE for the mock school. The bands are shared/onboarding-catalog.ts.
import { gradeFor } from '@shared/onboarding-catalog'
import { gradeVariantFor, type GradingSchemeKey } from '@shared/exams'
import { isApiSource } from '@/data/source'
import { cachedGradingScheme } from './read'

export const gradingScheme = (): GradingSchemeKey => (isApiSource() ? cachedGradingScheme() : null) ?? 'cbse'

/** The grade for a percentage (0–100) under the school's scheme. */
export const gradeOfPct = (pct: number) => gradeFor(gradingScheme(), pct)

/** The grade-pill colour for the school's scheme (for CBSE, exactly the app's gradeVariant). */
export const gradeVariantOf = (grade: string) => gradeVariantFor(gradingScheme(), grade)
