import type { Translation } from '../types'
import type en from '../en/ui'

const hi: Translation<typeof en> = {
  'status.good': 'अच्छा',
  'status.warn': 'ध्यान दें',
  'status.bad': 'कार्रवाई ज़रूरी',
  'status.neutral': 'सामान्य',

  'module.adm': 'प्रवेश',
  'module.stu': 'छात्र',
  'module.att': 'उपस्थिति',
  'module.aca': 'शैक्षणिक',
  'module.fin': 'वित्त',
  'module.hr': 'HR और वेतन',
  'module.com': 'संचार',
  'module.ops': 'संचालन',
  'module.hos': 'छात्रावास',
  'module.rep': 'रिपोर्ट',
  'module.ai': 'AI कोपायलट',

  'dialog.stepOf': 'चरण {current} / {total}',

  'masterDetail.hideList': 'सूची छिपाएँ',
  'masterDetail.showList': 'सूची दिखाएँ',
  'masterDetail.backToList': 'सूची पर वापस जाएँ',

  'attachment.downloaded': 'अटैचमेंट डाउनलोड हो गया',
  'attachment.demo': 'डेमो दस्तावेज़ का पूर्वावलोकन',

  loading: 'लोड हो रहा है…',

  'error.title': 'कुछ गड़बड़ हो गई',
  'error.body': 'यह पेज लोड नहीं हो सका। फिर से कोशिश करें, और अगर ऐसा बार-बार हो, तो अपने होम पेज पर लौट जाएँ।',
  'error.home': 'होम पर जाएँ',

  'dataTable.rowDensity': 'पंक्तियों की सघनता',
  'dataTable.comfortable': 'खुली पंक्तियाँ',
  'dataTable.dense': 'सघन पंक्तियाँ',
  'dataTable.columns': 'कॉलम',
  'dataTable.showColumns': 'कॉलम दिखाएँ',
  'dataTable.bulkActions': 'सामूहिक कार्रवाई',
  'dataTable.selected': { one: '{count} चुना गया', other: '{count} चुने गए' },
  'dataTable.selectAll': 'सभी {count} चुनें',
  'dataTable.clearSelection': 'चयन हटाएँ',
  'dataTable.selectPage': 'इस पेज की सभी पंक्तियाँ चुनें',
  'dataTable.selectRow': 'पंक्ति चुनें',
  'dataTable.emptyTitle': 'अभी यहाँ कुछ नहीं है',
  'dataTable.emptyDescription': 'फ़िल्टर हटाएँ या नया रिकॉर्ड जोड़ें, वह यहाँ दिखेगा।',
  'dataTable.showing': '{total} में से {from}–{to}',
  'dataTable.rowsPerPage': 'प्रति पेज पंक्तियाँ',
  'dataTable.pageOf': 'पेज {page} / {pages}',
  'dataTable.previousPage': 'पिछला पेज',
  'dataTable.nextPage': 'अगला पेज',

  'filterBar.applied': 'लागू फ़िल्टर',
  'filterBar.remove': 'फ़िल्टर हटाएँ: {filter}',
  'filterBar.clear': 'सब हटाएँ',

  'placeholder.title': 'अगले चरण में आ रहा है',
  'placeholder.homeBody': '{label} अभी इस प्रीव्यू में शामिल नहीं है। तब तक साइडबार से बाकी ऐप देखें।',
  'placeholder.body': '{label} स्क्रीन अभी इस प्रीव्यू में शामिल नहीं है।',
  'placeholder.styleguide': 'डिज़ाइन सिस्टम खोलें',
  'placeholder.backTo': '{label} पर वापस जाएँ',
  'placeholder.for': '{section} के लिए',
  'placeholder.new': 'नया',
}

export default hi
