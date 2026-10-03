import type EN from '../en/auth'
import type { Translation } from '../types'

const hi: Translation<typeof EN> = {
  signIn: 'साइन इन करें',
  toSchool: '{school} में साइन इन करें',
  toYourSchool: 'अपने स्कूल में साइन इन करें',
  'tab.parent': 'अभिभावक',
  'tab.staff': 'स्टाफ़',
  backToSignIn: 'साइन इन पर वापस जाएँ',
  devSwitcher: 'डेमो भूमिका स्विचर',
  signedIn: '{name} के रूप में साइन इन किया',
  loading: 'लोड हो रहा है…',

  'parent.phoneLabel': 'मोबाइल नंबर',
  'parent.phoneHint': 'वही नंबर जो आपके स्कूल के पास है।',
  'parent.sendCode': 'कोड भेजें',
  'parent.codeSent': 'अगर {phone} स्कूल में पंजीकृत है, तो हमने उस पर 6 अंकों का कोड भेज दिया है।',
  'parent.codeLabel': '6 अंकों का कोड',
  'parent.verify': 'साइन इन करें',
  'parent.resendIn': '{seconds} सेकंड में कोड फिर से भेजें',
  'parent.resend': 'कोड फिर से भेजें',
  'parent.codeResent': 'कोड फिर से भेजा गया',
  'parent.changeNumber': 'नंबर बदलें',

  'picker.title': 'स्कूल चुनें',
  'picker.subtitle': 'आपका नंबर एक से ज़्यादा स्कूलों में पंजीकृत है। जिसे खोलना है, उसे चुनें।',
  'picker.continue': 'आगे बढ़ें',

  'staff.identifierLabel': 'ईमेल या मोबाइल नंबर',
  'staff.passwordLabel': 'पासवर्ड',
  'staff.remember': 'इस डिवाइस को 30 दिनों तक याद रखें',
  'staff.forgot': 'पासवर्ड भूल गए?',
  'staff.needSchool': 'स्टाफ़ अपने स्कूल के School OS पते पर साइन इन करता है। स्कूल का भेजा हुआ लिंक खोलें।',

  'totp.title': 'अपना ऑथेंटिकेटर कोड डालें',
  'totp.subtitle': 'अपना ऑथेंटिकेटर ऐप खोलें और School OS के लिए दिखाया गया 6 अंकों का कोड डालें।',
  'totp.setupTitle': 'ऑथेंटिकेटर ऐप सेट करें',
  'totp.setupBody':
    'आपका स्कूल एडमिन और अकाउंटेंट खातों के लिए ऑथेंटिकेटर ऐप ज़रूरी रखता है। यह की Google Authenticator या Microsoft Authenticator जैसे ऐप में जोड़ें, फिर ऐप में दिखा कोड डालें।',
  'totp.key': 'सेटअप की',
  'totp.copy': 'की कॉपी करें',
  'totp.copied': 'की कॉपी हो गई',
  'totp.codeLabel': 'कोड',
  'totp.verify': 'कोड जाँचें',

  'forgot.title': 'अपना पासवर्ड रीसेट करें',
  'forgot.body': 'अपना ईमेल या मोबाइल नंबर डालें। हम आपके खाते वाले फ़ोन पर 6 अंकों का कोड भेजेंगे।',
  'forgot.send': 'रीसेट कोड भेजें',
  'forgot.sent': 'अगर खाता मौजूद है, तो हमने कोड भेज दिया है।',
  'forgot.newPassword': 'नया पासवर्ड',
  'forgot.passwordHint': 'कम से कम 10 अक्षर।',
  'forgot.reset': 'पासवर्ड रीसेट करें',
  'forgot.done': 'पासवर्ड रीसेट हो गया। नए पासवर्ड से साइन इन करें।',

  'invite.title': 'अपना पासवर्ड सेट करें',
  'invite.body': 'नमस्ते {name}। School OS पर {school} से जुड़ना पूरा करने के लिए पासवर्ड चुनें।',
  'invite.existingBody': 'आपके पास पहले से School OS पासवर्ड है। इस स्कूल को अपने खाते में जोड़ने के लिए उसे डालें।',
  'invite.confirm': 'पासवर्ड की पुष्टि करें',
  'invite.mismatch': 'दोनों पासवर्ड मेल नहीं खाते।',
  'invite.submit': 'पासवर्ड सेट करें और साइन इन करें',
  'invite.incomplete': 'यह आमंत्रण लिंक अधूरा है। इसे आमंत्रण ईमेल या संदेश से फिर से खोलें।',
  'invite.invalid': 'इस आमंत्रण लिंक की अवधि खत्म हो गई है या इसका उपयोग हो चुका है। स्कूल कार्यालय से नया लिंक माँगें।',

  'platform.title': 'प्लेटफ़ॉर्म कंसोल',
  'platform.subtitle': 'School OS टीम के लिए। स्कूल स्टाफ़ और अभिभावक अपने स्कूल के पते पर साइन इन करते हैं।',
  'platform.email': 'ईमेल',
  'platform.continue': 'आगे बढ़ें',

  'error.invalid_code': 'यह कोड गलत है या इसकी अवधि खत्म हो गई है।',
  'error.invalid_credentials': 'ईमेल, मोबाइल नंबर या पासवर्ड गलत है।',
  'error.account_locked': 'बहुत ज़्यादा प्रयास हुए। 15 मिनट बाद फिर से कोशिश करें।',
  'error.rate_limited': 'बहुत ज़्यादा अनुरोध। कुछ मिनट रुककर फिर से कोशिश करें।',
  'error.school_not_found': 'इस पते पर कोई स्कूल नहीं है।',
  'error.school_unavailable': 'इस स्कूल के लिए अभी साइन इन उपलब्ध नहीं है।',
  'error.network': 'School OS से संपर्क नहीं हो सका। अपना कनेक्शन जाँचें।',
  'error.generic': 'कुछ गड़बड़ हो गई। फिर से कोशिश करें।',
  'error.phone': '10 अंकों का मोबाइल नंबर डालें।',
  'error.code': '6 अंकों का कोड डालें।',
  'error.passwordShort': 'कम से कम 10 अक्षर रखें।',
  'error.required': 'इसे भरें।',
}

export default hi
