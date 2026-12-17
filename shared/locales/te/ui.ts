import type { Translation } from '../types'
import type en from '../en/ui'

const te: Translation<typeof en> = {
  'status.good': 'బాగుంది',
  'status.warn': 'గమనించండి',
  'status.bad': 'చర్య అవసరం',
  'status.neutral': 'సాధారణం',

  'module.adm': 'ప్రవేశాలు',
  'module.stu': 'విద్యార్థులు',
  'module.att': 'హాజరు',
  'module.aca': 'విద్యా విభాగం',
  'module.fin': 'ఆర్థికం',
  'module.hr': 'HR & జీతాలు',
  'module.com': 'సమాచారం',
  'module.ops': 'కార్యకలాపాలు',
  'module.hos': 'వసతి గృహం',
  'module.rep': 'నివేదికలు',
  'module.ai': 'AI కోపైలట్',

  'dialog.stepOf': 'దశ {current} / {total}',

  'masterDetail.hideList': 'జాబితా దాచండి',
  'masterDetail.showList': 'జాబితా చూపించండి',
  'masterDetail.backToList': 'జాబితాకు తిరిగి',

  'attachment.downloaded': 'అటాచ్‌మెంట్ డౌన్‌లోడ్ అయింది',
  'attachment.demo': 'డెమో పత్రం ప్రివ్యూ',

  loading: 'లోడ్ అవుతోంది…',

  'error.title': 'ఏదో పొరపాటు జరిగింది',
  'error.body': 'ఈ పేజీ లోడ్ కాలేదు. మళ్ళీ ప్రయత్నించండి; ఇలాగే కొనసాగితే మీ హోమ్ పేజీకి తిరిగి వెళ్ళండి.',
  'error.home': 'హోమ్‌కు వెళ్ళండి',

  'dataTable.rowDensity': 'వరుసల మధ్య దూరం',
  'dataTable.comfortable': 'విశాలమైన వరుసలు',
  'dataTable.dense': 'దగ్గరి వరుసలు',
  'dataTable.columns': 'కాలమ్‌లు',
  'dataTable.showColumns': 'కాలమ్‌లు చూపించండి',
  'dataTable.bulkActions': 'సామూహిక చర్యలు',
  'dataTable.selected': { one: '{count} ఎంచుకోబడింది', other: '{count} ఎంచుకోబడ్డాయి' },
  'dataTable.selectAll': 'మొత్తం {count} ఎంచుకోండి',
  'dataTable.clearSelection': 'ఎంపిక తీసివేయండి',
  'dataTable.selectPage': 'ఈ పేజీలోని అన్ని వరుసలు ఎంచుకోండి',
  'dataTable.selectRow': 'వరుస ఎంచుకోండి',
  'dataTable.emptyTitle': 'ఇక్కడ ఇంకా ఏమీ లేదు',
  'dataTable.emptyDescription': 'ఫిల్టర్‌లు తీసివేయండి లేదా కొత్త రికార్డు జోడించండి, అది ఇక్కడ కనిపిస్తుంది.',
  'dataTable.showing': '{total}లో {from}–{to}',
  'dataTable.rowsPerPage': 'ఒక్కో పేజీకి వరుసలు',
  'dataTable.pageOf': 'పేజీ {page} / {pages}',
  'dataTable.previousPage': 'మునుపటి పేజీ',
  'dataTable.nextPage': 'తర్వాతి పేజీ',

  'filterBar.applied': 'వర్తింపజేసిన ఫిల్టర్‌లు',
  'filterBar.remove': 'ఫిల్టర్ తీసివేయండి: {filter}',
  'filterBar.clear': 'తీసివేయండి',

  'placeholder.title': 'తర్వాతి దశలో వస్తుంది',
  'placeholder.homeBody': '{label} ఇంకా ఈ ప్రివ్యూలో లేదు. అప్పటివరకు సైడ్‌బార్ ఉపయోగించి చూడండి.',
  'placeholder.body': '{label} స్క్రీన్ ఇంకా ఈ ప్రివ్యూలో లేదు.',
  'placeholder.styleguide': 'డిజైన్ సిస్టమ్ తెరవండి',
  'placeholder.backTo': 'తిరిగి: {label}',
  'placeholder.for': '{section} కోసం',
  'placeholder.new': 'కొత్తది',
}

export default te
