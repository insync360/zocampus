// THE PRIVACY NOTICE AND THE CONSENT WORDING (Prompt 35; PRD CMP-1). The one place the text parents agree to lives.
//
// DRAFT: NEEDS LAWYER REVIEW. Everything in this file was written by the product team as a plain-language placeholder.
// It is not legal advice and has not been checked against the Digital Personal Data Protection Act, 2023 or its rules.
// A lawyer's version replaces it here: add a new entry to PRIVACY_NOTICES with a new `version` (never edit or remove an
// old one: a consent record names the version the parent saw, and that text must stay readable), then point
// CURRENT_NOTICE_VERSION at it. Parents are asked again whenever the current version changes.
//
// The Hindi, Kannada and Telugu were machine-written and need a native speaker's review as well (CLAUDE.md
// "Languages"). Telugu was added to DRAFT_1 in Dec 2026 as a new language for the same text, not a change to it.
import type { ConsentPurpose } from './privacy'

export type NoticeLanguage = 'en' | 'hi' | 'kn' | 'te'

export interface NoticeText {
  title: string
  /** Shown above everything, in every language, until a lawyer's version is published. */
  draftLabel: string
  intro: string
  /** What the school does with the child's data whether or not the parent agrees to the optional uses below. */
  always: string
  optionalHeading: string
  purposes: Record<ConsentPurpose, { label: string; body: string }>
  rights: string
  withdraw: string
}

export interface PrivacyNotice {
  version: string
  /** 'draft' until a lawyer has approved the wording. */
  status: 'draft' | 'approved'
  text: Record<NoticeLanguage, NoticeText>
}

const DRAFT_1: PrivacyNotice = {
  version: 'draft-1',
  status: 'draft',
  text: {
    en: {
      title: 'How the school uses your child’s information',
      draftLabel: 'Draft: needs lawyer review',
      intro:
        'The school keeps your child’s records in this app: admission details, attendance, homework, marks, fees and messages with teachers. You can see them here at any time.',
      always:
        'The school needs these records to teach your child and run the school. The choices below are separate and optional. Saying no to any of them does not affect your child’s place at the school.',
      optionalHeading: 'Your choices',
      purposes: {
        photographs: {
          label: 'Photographs',
          body: 'The school may show photographs of your child in this app, for example in class or event photos.',
        },
        sms: {
          label: 'SMS messages',
          body: 'The school may send you school messages by SMS. Sign-in codes are always sent, because you need them to sign in.',
        },
        whatsapp: {
          label: 'WhatsApp messages',
          body: 'The school may send you school messages on WhatsApp. Sign-in codes are always sent, because you need them to sign in.',
        },
        location: {
          label: 'Bus location',
          body: 'The school may show you where your child’s school bus is.',
        },
      },
      rights:
        'You can ask the school to show you your child’s information, to correct it or to delete it, and you can raise a complaint. Use “My data” in this app.',
      withdraw: 'You can change any of these choices at any time in “My data”.',
    },
    hi: {
      title: 'स्कूल आपके बच्चे की जानकारी का उपयोग कैसे करता है',
      draftLabel: 'मसौदा: वकील की समीक्षा बाकी है',
      intro:
        'स्कूल आपके बच्चे के रिकॉर्ड इस ऐप में रखता है: प्रवेश का विवरण, उपस्थिति, गृहकार्य, अंक, फ़ीस और शिक्षकों के साथ संदेश। आप इन्हें यहाँ कभी भी देख सकते हैं।',
      always:
        'आपके बच्चे को पढ़ाने और स्कूल चलाने के लिए स्कूल को इन रिकॉर्ड की ज़रूरत है। नीचे दिए गए विकल्प अलग और वैकल्पिक हैं। इनमें से किसी को भी मना करने से स्कूल में आपके बच्चे की जगह पर कोई असर नहीं पड़ता।',
      optionalHeading: 'आपके विकल्प',
      purposes: {
        photographs: {
          label: 'तस्वीरें',
          body: 'स्कूल इस ऐप में आपके बच्चे की तस्वीरें दिखा सकता है, जैसे कक्षा या कार्यक्रम की तस्वीरें।',
        },
        sms: {
          label: 'SMS संदेश',
          body: 'स्कूल आपको SMS से स्कूल के संदेश भेज सकता है। साइन-इन कोड हमेशा भेजे जाते हैं, क्योंकि साइन इन करने के लिए उनकी ज़रूरत होती है।',
        },
        whatsapp: {
          label: 'WhatsApp संदेश',
          body: 'स्कूल आपको WhatsApp पर स्कूल के संदेश भेज सकता है। साइन-इन कोड हमेशा भेजे जाते हैं, क्योंकि साइन इन करने के लिए उनकी ज़रूरत होती है।',
        },
        location: {
          label: 'बस की लोकेशन',
          body: 'स्कूल आपको दिखा सकता है कि आपके बच्चे की स्कूल बस कहाँ है।',
        },
      },
      rights:
        'आप स्कूल से अपने बच्चे की जानकारी दिखाने, उसे ठीक करने या हटाने के लिए कह सकते हैं, और शिकायत दर्ज कर सकते हैं। इसके लिए इस ऐप में “मेरा डेटा” खोलें।',
      withdraw: 'आप इनमें से कोई भी विकल्प “मेरा डेटा” में कभी भी बदल सकते हैं।',
    },
    kn: {
      title: 'ಶಾಲೆಯು ನಿಮ್ಮ ಮಗುವಿನ ಮಾಹಿತಿಯನ್ನು ಹೇಗೆ ಬಳಸುತ್ತದೆ',
      draftLabel: 'ಕರಡು: ವಕೀಲರ ಪರಿಶೀಲನೆ ಬಾಕಿ ಇದೆ',
      intro:
        'ಶಾಲೆಯು ನಿಮ್ಮ ಮಗುವಿನ ದಾಖಲೆಗಳನ್ನು ಈ ಆ್ಯಪ್‌ನಲ್ಲಿ ಇಡುತ್ತದೆ: ಪ್ರವೇಶದ ವಿವರಗಳು, ಹಾಜರಾತಿ, ಮನೆಗೆಲಸ, ಅಂಕಗಳು, ಶುಲ್ಕ ಮತ್ತು ಶಿಕ್ಷಕರೊಂದಿಗಿನ ಸಂದೇಶಗಳು. ನೀವು ಇವುಗಳನ್ನು ಇಲ್ಲಿ ಯಾವಾಗ ಬೇಕಾದರೂ ನೋಡಬಹುದು.',
      always:
        'ನಿಮ್ಮ ಮಗುವಿಗೆ ಕಲಿಸಲು ಮತ್ತು ಶಾಲೆಯನ್ನು ನಡೆಸಲು ಶಾಲೆಗೆ ಈ ದಾಖಲೆಗಳು ಬೇಕು. ಕೆಳಗಿನ ಆಯ್ಕೆಗಳು ಪ್ರತ್ಯೇಕ ಮತ್ತು ಐಚ್ಛಿಕ. ಇವುಗಳಲ್ಲಿ ಯಾವುದಕ್ಕಾದರೂ ಬೇಡ ಎಂದರೆ ಶಾಲೆಯಲ್ಲಿ ನಿಮ್ಮ ಮಗುವಿನ ಸ್ಥಾನಕ್ಕೆ ಯಾವುದೇ ತೊಂದರೆ ಆಗುವುದಿಲ್ಲ.',
      optionalHeading: 'ನಿಮ್ಮ ಆಯ್ಕೆಗಳು',
      purposes: {
        photographs: {
          label: 'ಫೋಟೋಗಳು',
          body: 'ಶಾಲೆಯು ಈ ಆ್ಯಪ್‌ನಲ್ಲಿ ನಿಮ್ಮ ಮಗುವಿನ ಫೋಟೋಗಳನ್ನು ತೋರಿಸಬಹುದು, ಉದಾಹರಣೆಗೆ ತರಗತಿ ಅಥವಾ ಕಾರ್ಯಕ್ರಮದ ಫೋಟೋಗಳು.',
        },
        sms: {
          label: 'SMS ಸಂದೇಶಗಳು',
          body: 'ಶಾಲೆಯು ನಿಮಗೆ SMS ಮೂಲಕ ಶಾಲೆಯ ಸಂದೇಶಗಳನ್ನು ಕಳುಹಿಸಬಹುದು. ಸೈನ್-ಇನ್ ಕೋಡ್‌ಗಳನ್ನು ಯಾವಾಗಲೂ ಕಳುಹಿಸಲಾಗುತ್ತದೆ, ಏಕೆಂದರೆ ಸೈನ್ ಇನ್ ಮಾಡಲು ಅವು ಬೇಕು.',
        },
        whatsapp: {
          label: 'WhatsApp ಸಂದೇಶಗಳು',
          body: 'ಶಾಲೆಯು ನಿಮಗೆ WhatsApp ನಲ್ಲಿ ಶಾಲೆಯ ಸಂದೇಶಗಳನ್ನು ಕಳುಹಿಸಬಹುದು. ಸೈನ್-ಇನ್ ಕೋಡ್‌ಗಳನ್ನು ಯಾವಾಗಲೂ ಕಳುಹಿಸಲಾಗುತ್ತದೆ, ಏಕೆಂದರೆ ಸೈನ್ ಇನ್ ಮಾಡಲು ಅವು ಬೇಕು.',
        },
        location: {
          label: 'ಬಸ್ ಇರುವ ಸ್ಥಳ',
          body: 'ನಿಮ್ಮ ಮಗುವಿನ ಶಾಲಾ ಬಸ್ ಎಲ್ಲಿದೆ ಎಂದು ಶಾಲೆಯು ನಿಮಗೆ ತೋರಿಸಬಹುದು.',
        },
      },
      rights:
        'ನಿಮ್ಮ ಮಗುವಿನ ಮಾಹಿತಿಯನ್ನು ತೋರಿಸಲು, ಸರಿಪಡಿಸಲು ಅಥವಾ ಅಳಿಸಲು ನೀವು ಶಾಲೆಯನ್ನು ಕೇಳಬಹುದು, ಮತ್ತು ದೂರು ನೀಡಬಹುದು. ಇದಕ್ಕಾಗಿ ಈ ಆ್ಯಪ್‌ನಲ್ಲಿ “ನನ್ನ ಡೇಟಾ” ತೆರೆಯಿರಿ.',
      withdraw: 'ಈ ಯಾವುದೇ ಆಯ್ಕೆಯನ್ನು ನೀವು “ನನ್ನ ಡೇಟಾ” ದಲ್ಲಿ ಯಾವಾಗ ಬೇಕಾದರೂ ಬದಲಾಯಿಸಬಹುದು.',
    },
    te: {
      title: 'పాఠశాల మీ పిల్లల సమాచారాన్ని ఎలా ఉపయోగిస్తుంది',
      draftLabel: 'ముసాయిదా: న్యాయవాది సమీక్ష పెండింగ్‌లో ఉంది',
      intro:
        'పాఠశాల మీ పిల్లల రికార్డులను ఈ యాప్‌లో ఉంచుతుంది: ప్రవేశ వివరాలు, హాజరు, హోంవర్క్, మార్కులు, ఫీజులు మరియు ఉపాధ్యాయులతో సందేశాలు. మీరు వీటిని ఇక్కడ ఎప్పుడైనా చూడవచ్చు.',
      always:
        'మీ పిల్లలకు బోధించడానికి మరియు పాఠశాలను నడపడానికి పాఠశాలకు ఈ రికార్డులు అవసరం. కింది ఎంపికలు వేర్వేరు, ఐచ్ఛికం. వీటిలో దేనికైనా వద్దు అంటే పాఠశాలలో మీ పిల్లల స్థానానికి ఎలాంటి ఇబ్బంది ఉండదు.',
      optionalHeading: 'మీ ఎంపికలు',
      purposes: {
        photographs: {
          label: 'ఫోటోలు',
          body: 'పాఠశాల ఈ యాప్‌లో మీ పిల్లల ఫోటోలను చూపించవచ్చు, ఉదాహరణకు తరగతి లేదా కార్యక్రమ ఫోటోలు.',
        },
        sms: {
          label: 'SMS సందేశాలు',
          body: 'పాఠశాల మీకు SMS ద్వారా పాఠశాల సందేశాలను పంపవచ్చు. సైన్-ఇన్ కోడ్‌లు ఎల్లప్పుడూ పంపబడతాయి, ఎందుకంటే సైన్ ఇన్ చేయడానికి అవి అవసరం.',
        },
        whatsapp: {
          label: 'WhatsApp సందేశాలు',
          body: 'పాఠశాల మీకు WhatsApp లో పాఠశాల సందేశాలను పంపవచ్చు. సైన్-ఇన్ కోడ్‌లు ఎల్లప్పుడూ పంపబడతాయి, ఎందుకంటే సైన్ ఇన్ చేయడానికి అవి అవసరం.',
        },
        location: {
          label: 'బస్సు ఉన్న ప్రదేశం',
          body: 'మీ పిల్లల పాఠశాల బస్సు ఎక్కడ ఉందో పాఠశాల మీకు చూపించవచ్చు.',
        },
      },
      rights:
        'మీ పిల్లల సమాచారాన్ని చూపించమని, సరిచేయమని లేదా తొలగించమని మీరు పాఠశాలను అడగవచ్చు, మరియు ఫిర్యాదు చేయవచ్చు. దీని కోసం ఈ యాప్‌లో “నా డేటా, గోప్యత” తెరవండి.',
      withdraw: 'ఈ ఎంపికలలో దేనినైనా మీరు “నా డేటా, గోప్యత” లో ఎప్పుడైనా మార్చవచ్చు.',
    },
  },
}

/** Every version ever shown, oldest first. Append only. */
export const PRIVACY_NOTICES: readonly PrivacyNotice[] = [DRAFT_1]

/** The version parents are asked about now. */
export const CURRENT_NOTICE_VERSION = DRAFT_1.version

export function noticeByVersion(version: string): PrivacyNotice | undefined {
  return PRIVACY_NOTICES.find((n) => n.version === version)
}

export function currentNotice(): PrivacyNotice {
  return noticeByVersion(CURRENT_NOTICE_VERSION)!
}

export function noticeLanguage(lang: string | null | undefined): NoticeLanguage {
  return lang === 'hi' || lang === 'kn' || lang === 'te' ? lang : 'en'
}
