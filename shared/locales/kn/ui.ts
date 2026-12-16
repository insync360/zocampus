import type { Translation } from '../types'
import type en from '../en/ui'

const kn: Translation<typeof en> = {
  'status.good': 'ಉತ್ತಮ',
  'status.warn': 'ಗಮನಿಸಿ',
  'status.bad': 'ಕ್ರಮ ಅಗತ್ಯ',
  'status.neutral': 'ಸಾಮಾನ್ಯ',

  'module.adm': 'ಪ್ರವೇಶ',
  'module.stu': 'ವಿದ್ಯಾರ್ಥಿಗಳು',
  'module.att': 'ಹಾಜರಾತಿ',
  'module.aca': 'ಶೈಕ್ಷಣಿಕ',
  'module.fin': 'ಹಣಕಾಸು',
  'module.hr': 'HR ಮತ್ತು ವೇತನ',
  'module.com': 'ಸಂವಹನ',
  'module.ops': 'ಕಾರ್ಯಾಚರಣೆ',
  'module.hos': 'ವಸತಿ ನಿಲಯ',
  'module.rep': 'ವರದಿಗಳು',
  'module.ai': 'AI ಕೋಪೈಲಟ್',

  'dialog.stepOf': 'ಹಂತ {current} / {total}',

  'masterDetail.hideList': 'ಪಟ್ಟಿ ಮರೆಮಾಡಿ',
  'masterDetail.showList': 'ಪಟ್ಟಿ ತೋರಿಸಿ',
  'masterDetail.backToList': 'ಪಟ್ಟಿಗೆ ಹಿಂತಿರುಗಿ',

  'attachment.downloaded': 'ಲಗತ್ತು ಡೌನ್‌ಲೋಡ್ ಆಗಿದೆ',
  'attachment.demo': 'ಡೆಮೊ ದಾಖಲೆಯ ಮುನ್ನೋಟ',

  loading: 'ಲೋಡ್ ಆಗುತ್ತಿದೆ…',

  'error.title': 'ಏನೋ ತಪ್ಪಾಗಿದೆ',
  'error.body': 'ಈ ಪುಟ ಲೋಡ್ ಆಗಲಿಲ್ಲ. ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ; ಇದು ಮುಂದುವರಿದರೆ ನಿಮ್ಮ ಮುಖಪುಟಕ್ಕೆ ಹಿಂತಿರುಗಿ.',
  'error.home': 'ಮುಖಪುಟಕ್ಕೆ ಹೋಗಿ',

  'dataTable.rowDensity': 'ಸಾಲುಗಳ ಅಂತರ',
  'dataTable.comfortable': 'ವಿಶಾಲ ಸಾಲುಗಳು',
  'dataTable.dense': 'ದಟ್ಟ ಸಾಲುಗಳು',
  'dataTable.columns': 'ಕಾಲಮ್‌ಗಳು',
  'dataTable.showColumns': 'ಕಾಲಮ್‌ಗಳನ್ನು ತೋರಿಸಿ',
  'dataTable.bulkActions': 'ಗುಂಪು ಕ್ರಿಯೆಗಳು',
  'dataTable.selected': { one: '{count} ಆಯ್ಕೆಯಾಗಿದೆ', other: '{count} ಆಯ್ಕೆಯಾಗಿವೆ' },
  'dataTable.selectAll': 'ಎಲ್ಲಾ {count} ಆಯ್ಕೆಮಾಡಿ',
  'dataTable.clearSelection': 'ಆಯ್ಕೆ ತೆರವುಗೊಳಿಸಿ',
  'dataTable.selectPage': 'ಈ ಪುಟದ ಎಲ್ಲಾ ಸಾಲುಗಳನ್ನು ಆಯ್ಕೆಮಾಡಿ',
  'dataTable.selectRow': 'ಸಾಲು ಆಯ್ಕೆಮಾಡಿ',
  'dataTable.emptyTitle': 'ಇಲ್ಲಿ ಇನ್ನೂ ಏನೂ ಇಲ್ಲ',
  'dataTable.emptyDescription': 'ಫಿಲ್ಟರ್‌ಗಳನ್ನು ತೆರವುಗೊಳಿಸಿ ಅಥವಾ ಹೊಸ ದಾಖಲೆ ಸೇರಿಸಿ, ಅದು ಇಲ್ಲಿ ಕಾಣಿಸುತ್ತದೆ.',
  'dataTable.showing': '{total} ರಲ್ಲಿ {from}–{to}',
  'dataTable.rowsPerPage': 'ಪ್ರತಿ ಪುಟಕ್ಕೆ ಸಾಲುಗಳು',
  'dataTable.pageOf': 'ಪುಟ {page} / {pages}',
  'dataTable.previousPage': 'ಹಿಂದಿನ ಪುಟ',
  'dataTable.nextPage': 'ಮುಂದಿನ ಪುಟ',

  'filterBar.applied': 'ಅನ್ವಯಿಸಿದ ಫಿಲ್ಟರ್‌ಗಳು',
  'filterBar.remove': 'ಫಿಲ್ಟರ್ ತೆಗೆದುಹಾಕಿ: {filter}',
  'filterBar.clear': 'ತೆರವುಗೊಳಿಸಿ',

  'placeholder.title': 'ಮುಂದಿನ ಹಂತದಲ್ಲಿ ಬರಲಿದೆ',
  'placeholder.homeBody': '{label} ಇನ್ನೂ ಈ ಪೂರ್ವವೀಕ್ಷಣೆಯಲ್ಲಿ ಸೇರಿಲ್ಲ. ಅಲ್ಲಿಯವರೆಗೆ ಸೈಡ್‌ಬಾರ್ ಬಳಸಿ ನೋಡಿ.',
  'placeholder.body': '{label} ಪರದೆ ಇನ್ನೂ ಈ ಪೂರ್ವವೀಕ್ಷಣೆಯಲ್ಲಿ ಸೇರಿಲ್ಲ.',
  'placeholder.styleguide': 'ಡಿಸೈನ್ ಸಿಸ್ಟಮ್ ತೆರೆಯಿರಿ',
  'placeholder.backTo': 'ಹಿಂತಿರುಗಿ: {label}',
  'placeholder.for': '{section} ಗಾಗಿ',
  'placeholder.new': 'ಹೊಸದು',
}

export default kn
