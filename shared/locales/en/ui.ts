import type { Dict } from '../types'

/** Shared components in src/components/app (DataTable, FilterBar, StatusPill, dialogs, error and loading states) and src/pages/PlaceholderPage. */
export default {
  // StatusPill default labels and AlertRow's screen-reader prefix (STATUS in src/lib/design.ts)
  'status.good': 'Good',
  'status.warn': 'Attention',
  'status.bad': 'Action',
  'status.neutral': 'Neutral',

  // ModuleChip default names (MODULES in src/lib/design.ts)
  'module.adm': 'Admissions',
  'module.stu': 'Students',
  'module.att': 'Attendance',
  'module.aca': 'Academics',
  'module.fin': 'Finance',
  'module.hr': 'HR & Payroll',
  'module.com': 'Communication',
  'module.ops': 'Operations',
  'module.hos': 'Hostel',
  'module.rep': 'Reports',
  'module.ai': 'AI Copilot',

  // Dialog / StepIndicator
  'dialog.stepOf': 'Step {current} of {total}',

  // MasterDetail
  'masterDetail.hideList': 'Hide list',
  'masterDetail.showList': 'Show list',
  'masterDetail.backToList': 'Back to list',

  // AttachmentPreview
  'attachment.downloaded': 'Attachment downloaded',
  'attachment.demo': 'Preview of a demo document',

  // PageSkeleton
  loading: 'Loading…',

  // ErrorFallback
  'error.title': 'Something went wrong',
  'error.body': "This page couldn't load. Try again, and if it keeps happening, go back to your home page.",
  'error.home': 'Go to home',

  // DataTable
  'dataTable.rowDensity': 'Row density',
  'dataTable.comfortable': 'Comfortable rows',
  'dataTable.dense': 'Dense rows',
  'dataTable.columns': 'Columns',
  'dataTable.showColumns': 'Show columns',
  'dataTable.bulkActions': 'Bulk actions',
  'dataTable.selected': { one: '{count} selected', other: '{count} selected' },
  'dataTable.selectAll': 'Select all {count}',
  'dataTable.clearSelection': 'Clear selection',
  'dataTable.selectPage': 'Select all rows on this page',
  'dataTable.selectRow': 'Select row',
  'dataTable.emptyTitle': 'Nothing here yet',
  'dataTable.emptyDescription': 'Clear the filters or add a new record to see it here.',
  'dataTable.showing': 'Showing {from}–{to} of {total}',
  'dataTable.rowsPerPage': 'Rows per page',
  'dataTable.pageOf': 'Page {page} of {pages}',
  'dataTable.previousPage': 'Previous page',
  'dataTable.nextPage': 'Next page',

  // FilterBar
  'filterBar.applied': 'Applied filters',
  'filterBar.remove': 'Remove filter {filter}',
  'filterBar.clear': 'Clear',

  // PlaceholderPage
  'placeholder.title': 'Coming in the next step',
  'placeholder.homeBody': '{label} is not part of this preview yet. Use the sidebar to look around.',
  'placeholder.body': 'The {label} screen is not part of this preview yet.',
  'placeholder.styleguide': 'Open the design system',
  'placeholder.backTo': 'Back to {label}',
  'placeholder.for': 'For {section}',
  'placeholder.new': 'new',
} satisfies Dict
