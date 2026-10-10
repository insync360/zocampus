// Cache keys shared by the dashboards loaders and readers (no imports, so the '@/mock' selectors can use them).

/** The below-threshold report's key in the dashboards cache: a level and a section (API id; '' = every section). */
export const belowThresholdKey = (threshold: number, sectionId = '') => `${threshold}|${sectionId}`
