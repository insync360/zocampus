import type EN from '../en/auth'
import type { Translation } from '../types'

const kn: Translation<typeof EN> = {
  signIn: 'ಸೈನ್ ಇನ್ ಮಾಡಿ',
  toSchool: 'ಶಾಲೆ: {school} · ಸೈನ್ ಇನ್ ಮಾಡಿ',
  toYourSchool: 'ನಿಮ್ಮ ಶಾಲೆಗೆ ಸೈನ್ ಇನ್ ಮಾಡಿ',
  'tab.parent': 'ಪೋಷಕರು',
  'tab.staff': 'ಸಿಬ್ಬಂದಿ',
  backToSignIn: 'ಸೈನ್ ಇನ್‌ಗೆ ಹಿಂತಿರುಗಿ',
  devSwitcher: 'ಡೆಮೊ ಪಾತ್ರ ಬದಲಾವಣೆ',
  signedIn: 'ಸೈನ್ ಇನ್ ಆಗಿದೆ: {name}',
  loading: 'ಲೋಡ್ ಆಗುತ್ತಿದೆ…',

  'parent.phoneLabel': 'ಮೊಬೈಲ್ ಸಂಖ್ಯೆ',
  'parent.phoneHint': 'ನಿಮ್ಮ ಶಾಲೆಯ ಬಳಿ ಇರುವ ಸಂಖ್ಯೆ.',
  'parent.sendCode': 'ಕೋಡ್ ಕಳುಹಿಸಿ',
  'parent.codeSent': 'ಈ ಸಂಖ್ಯೆ ಶಾಲೆಯಲ್ಲಿ ನೋಂದಾಯಿತವಾಗಿದ್ದರೆ, ಅದಕ್ಕೆ 6 ಅಂಕಿಯ ಕೋಡ್ ಕಳುಹಿಸಿದ್ದೇವೆ: {phone}',
  'parent.codeLabel': '6 ಅಂಕಿಯ ಕೋಡ್',
  'parent.verify': 'ಸೈನ್ ಇನ್ ಮಾಡಿ',
  'parent.resendIn': '{seconds} ಸೆಕೆಂಡ್‌ಗಳಲ್ಲಿ ಕೋಡ್ ಮತ್ತೆ ಕಳುಹಿಸಿ',
  'parent.resend': 'ಕೋಡ್ ಮತ್ತೆ ಕಳುಹಿಸಿ',
  'parent.codeResent': 'ಕೋಡ್ ಮತ್ತೆ ಕಳುಹಿಸಲಾಗಿದೆ',
  'parent.changeNumber': 'ಸಂಖ್ಯೆ ಬದಲಿಸಿ',

  'picker.title': 'ಶಾಲೆಯನ್ನು ಆರಿಸಿ',
  'picker.subtitle': 'ನಿಮ್ಮ ಸಂಖ್ಯೆ ಒಂದಕ್ಕಿಂತ ಹೆಚ್ಚು ಶಾಲೆಗಳಲ್ಲಿ ನೋಂದಾಯಿತವಾಗಿದೆ. ತೆರೆಯಬೇಕಾದ ಶಾಲೆಯನ್ನು ಆರಿಸಿ.',
  'picker.continue': 'ಮುಂದುವರಿಯಿರಿ',

  'staff.identifierLabel': 'ಇಮೇಲ್ ಅಥವಾ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ',
  'staff.passwordLabel': 'ಪಾಸ್‌ವರ್ಡ್',
  'staff.remember': 'ಈ ಸಾಧನವನ್ನು 30 ದಿನಗಳವರೆಗೆ ನೆನಪಿಡಿ',
  'staff.forgot': 'ಪಾಸ್‌ವರ್ಡ್ ಮರೆತಿರಾ?',
  'staff.needSchool': 'ಸಿಬ್ಬಂದಿ ತಮ್ಮ ಶಾಲೆಯ School OS ವಿಳಾಸದಲ್ಲಿ ಸೈನ್ ಇನ್ ಮಾಡುತ್ತಾರೆ. ಶಾಲೆ ಕಳುಹಿಸಿದ ಲಿಂಕ್ ತೆರೆಯಿರಿ.',

  'totp.title': 'ನಿಮ್ಮ ಅಥೆಂಟಿಕೇಟರ್ ಕೋಡ್ ನಮೂದಿಸಿ',
  'totp.subtitle': 'ನಿಮ್ಮ ಅಥೆಂಟಿಕೇಟರ್ ಆ್ಯಪ್ ತೆರೆದು School OS ಗಾಗಿ ತೋರಿಸುವ 6 ಅಂಕಿಯ ಕೋಡ್ ನಮೂದಿಸಿ.',
  'totp.setupTitle': 'ಅಥೆಂಟಿಕೇಟರ್ ಆ್ಯಪ್ ಹೊಂದಿಸಿ',
  'totp.setupBody':
    'ನಿಮ್ಮ ಶಾಲೆ ಅಡ್ಮಿನ್ ಮತ್ತು ಅಕೌಂಟೆಂಟ್ ಖಾತೆಗಳಿಗೆ ಅಥೆಂಟಿಕೇಟರ್ ಆ್ಯಪ್ ಕಡ್ಡಾಯ ಮಾಡಿದೆ. ಈ ಕೀಯನ್ನು Google Authenticator ಅಥವಾ Microsoft Authenticator ನಂತಹ ಆ್ಯಪ್‌ಗೆ ಸೇರಿಸಿ, ನಂತರ ಅದು ತೋರಿಸುವ ಕೋಡ್ ನಮೂದಿಸಿ.',
  'totp.key': 'ಸೆಟಪ್ ಕೀ',
  'totp.copy': 'ಕೀ ನಕಲಿಸಿ',
  'totp.copied': 'ಕೀ ನಕಲಿಸಲಾಗಿದೆ',
  'totp.codeLabel': 'ಕೋಡ್',
  'totp.verify': 'ಕೋಡ್ ಪರಿಶೀಲಿಸಿ',

  'forgot.title': 'ನಿಮ್ಮ ಪಾಸ್‌ವರ್ಡ್ ಮರುಹೊಂದಿಸಿ',
  'forgot.body': 'ನಿಮ್ಮ ಇಮೇಲ್ ಅಥವಾ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ ನಮೂದಿಸಿ. ನಿಮ್ಮ ಖಾತೆಯ ಫೋನ್‌ಗೆ 6 ಅಂಕಿಯ ಕೋಡ್ ಕಳುಹಿಸುತ್ತೇವೆ.',
  'forgot.send': 'ಮರುಹೊಂದಿಸುವ ಕೋಡ್ ಕಳುಹಿಸಿ',
  'forgot.sent': 'ಖಾತೆ ಇದ್ದರೆ, ಕೋಡ್ ಕಳುಹಿಸಿದ್ದೇವೆ.',
  'forgot.newPassword': 'ಹೊಸ ಪಾಸ್‌ವರ್ಡ್',
  'forgot.passwordHint': 'ಕನಿಷ್ಠ 10 ಅಕ್ಷರಗಳು.',
  'forgot.reset': 'ಪಾಸ್‌ವರ್ಡ್ ಮರುಹೊಂದಿಸಿ',
  'forgot.done': 'ಪಾಸ್‌ವರ್ಡ್ ಮರುಹೊಂದಿಸಲಾಗಿದೆ. ಹೊಸ ಪಾಸ್‌ವರ್ಡ್‌ನಿಂದ ಸೈನ್ ಇನ್ ಮಾಡಿ.',

  'invite.title': 'ನಿಮ್ಮ ಪಾಸ್‌ವರ್ಡ್ ಹೊಂದಿಸಿ',
  'invite.body': 'ನಮಸ್ಕಾರ {name}. School OS ನಲ್ಲಿ ಶಾಲೆ ಸೇರುವುದನ್ನು ಪೂರ್ಣಗೊಳಿಸಲು ಪಾಸ್‌ವರ್ಡ್ ಆರಿಸಿ (ಶಾಲೆ: {school}).',
  'invite.existingBody': 'ನಿಮಗೆ ಈಗಾಗಲೇ School OS ಪಾಸ್‌ವರ್ಡ್ ಇದೆ. ಈ ಶಾಲೆಯನ್ನು ನಿಮ್ಮ ಖಾತೆಗೆ ಸೇರಿಸಲು ಅದನ್ನು ನಮೂದಿಸಿ.',
  'invite.confirm': 'ಪಾಸ್‌ವರ್ಡ್ ದೃಢೀಕರಿಸಿ',
  'invite.mismatch': 'ಪಾಸ್‌ವರ್ಡ್‌ಗಳು ಹೊಂದಿಕೆಯಾಗುತ್ತಿಲ್ಲ.',
  'invite.submit': 'ಪಾಸ್‌ವರ್ಡ್ ಹೊಂದಿಸಿ ಸೈನ್ ಇನ್ ಮಾಡಿ',
  'invite.incomplete': 'ಈ ಆಹ್ವಾನ ಲಿಂಕ್ ಅಪೂರ್ಣವಾಗಿದೆ. ಆಹ್ವಾನ ಇಮೇಲ್ ಅಥವಾ ಸಂದೇಶದಿಂದ ಇದನ್ನು ಮತ್ತೆ ತೆರೆಯಿರಿ.',
  'invite.invalid': 'ಈ ಆಹ್ವಾನ ಲಿಂಕ್‌ನ ಅವಧಿ ಮುಗಿದಿದೆ ಅಥವಾ ಈಗಾಗಲೇ ಬಳಸಲಾಗಿದೆ. ಶಾಲಾ ಕಚೇರಿಯಿಂದ ಹೊಸ ಲಿಂಕ್ ಕೇಳಿ.',

  'platform.title': 'ಪ್ಲಾಟ್‌ಫಾರ್ಮ್ ಕನ್ಸೋಲ್',
  'platform.subtitle': 'School OS ತಂಡಕ್ಕಾಗಿ. ಶಾಲಾ ಸಿಬ್ಬಂದಿ ಮತ್ತು ಪೋಷಕರು ತಮ್ಮ ಶಾಲೆಯ ವಿಳಾಸದಲ್ಲಿ ಸೈನ್ ಇನ್ ಮಾಡುತ್ತಾರೆ.',
  'platform.email': 'ಇಮೇಲ್',
  'platform.continue': 'ಮುಂದುವರಿಯಿರಿ',

  'error.invalid_code': 'ಈ ಕೋಡ್ ತಪ್ಪಾಗಿದೆ ಅಥವಾ ಅವಧಿ ಮುಗಿದಿದೆ.',
  'error.invalid_credentials': 'ಇಮೇಲ್, ಮೊಬೈಲ್ ಸಂಖ್ಯೆ ಅಥವಾ ಪಾಸ್‌ವರ್ಡ್ ತಪ್ಪಾಗಿದೆ.',
  'error.account_locked': 'ತುಂಬಾ ಪ್ರಯತ್ನಗಳಾಗಿವೆ. 15 ನಿಮಿಷಗಳ ನಂತರ ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.',
  'error.rate_limited': 'ತುಂಬಾ ವಿನಂತಿಗಳು. ಕೆಲವು ನಿಮಿಷ ಕಾದು ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.',
  'error.school_not_found': 'ಈ ವಿಳಾಸದಲ್ಲಿ ಯಾವುದೇ ಶಾಲೆ ಇಲ್ಲ.',
  'error.school_unavailable': 'ಈ ಶಾಲೆಗೆ ಸದ್ಯಕ್ಕೆ ಸೈನ್ ಇನ್ ಲಭ್ಯವಿಲ್ಲ.',
  'error.network': 'School OS ಅನ್ನು ತಲುಪಲಾಗಲಿಲ್ಲ. ನಿಮ್ಮ ಸಂಪರ್ಕ ಪರಿಶೀಲಿಸಿ.',
  'error.generic': 'ಏನೋ ತಪ್ಪಾಗಿದೆ. ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.',
  'error.phone': '10 ಅಂಕಿಯ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ ನಮೂದಿಸಿ.',
  'error.code': '6 ಅಂಕಿಯ ಕೋಡ್ ನಮೂದಿಸಿ.',
  'error.passwordShort': 'ಕನಿಷ್ಠ 10 ಅಕ್ಷರಗಳನ್ನು ಬಳಸಿ.',
  'error.required': 'ಇದನ್ನು ಭರ್ತಿ ಮಾಡಿ.',
}

export default kn
