-- 0049: Telugu ('te') as a fourth language, everywhere English, Hindi and Kannada are (Dec 2026).
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Expand only; the release before this one keeps working:
-- 1. Every CHECK that lists the languages ('en', 'hi', 'kn') gains 'te':
--    - schools.languages (0008): the languages a school offers;
--    - notifications.language (0014): the person's language for the push text;
--    - platform_message_templates.language (0016): the platform's templates;
--    - admission_visits.consent_lang (0043): the language the visit's consent was shown in.
--    guardians.language and consent_events.language are '^[a-z]{2}$' already.
-- 2. The platform's templates get their Telugu rows: the sign-in code (otp), the absent alert, a circular and the fee
--    reminder (test_message has only English). The Telugu is machine-written and needs a native speaker's review
--    before it is registered with DLT or Meta (CLAUDE.md). Like Kannada, no case ending straight after a placeholder,
--    so names come after a colon.
--    The otp row names the WhatsApp template zocampus_otp in Telugu ('te'), like 0042 did for the others. Meta has NOT
--    approved a Telugu zocampus_otp yet (the owner must submit one), so the WhatsApp adapter sends a Telugu parent's
--    code in English until it is (server/src/messaging/meta-whatsapp.ts, WHATSAPP_LANGUAGES_PENDING).
--    Rollback caveat: the previous release reads 'te' as English (templateLanguageOf) and takes whichever row of a key
--    it meets first, which row order does not decide (0038 and 0042 updated rows, so freed space may hold the Telugu
--    rows). Run against this database, an old release may pick the Telugu row for an English parent. On WhatsApp
--    that is the otp row, whose 'te' template Meta refuses with 132001, and the adapter retries in English. Nothing
--    goes out by SMS yet (no DLT ids), so it is harmless now; re-check this before DLT ids are added.
-- 3. Every school's message templates (0008, Communication → Templates) get a Telugu body where they have none
--    (shared/message-templates.ts; new schools get it from the onboarding seed), when their English is still the stock
--    text. A body a school already wrote in Telugu is kept, so running this again changes nothing.
SET LOCAL ROLE migrator;
SET lock_timeout = '5s';

-- ── 1. The language checks ──────────────────────────────────────────────────────────────────────────────────────────

ALTER TABLE schools DROP CONSTRAINT schools_languages_check;
ALTER TABLE schools ADD CONSTRAINT schools_languages_check
  CHECK (languages <@ ARRAY['en', 'hi', 'kn', 'te']::text[] AND 'en' = ANY (languages));

ALTER TABLE notifications DROP CONSTRAINT notifications_language_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_language_check CHECK (language IN ('en', 'hi', 'kn', 'te'));

ALTER TABLE platform_message_templates DROP CONSTRAINT platform_message_templates_language_check;
ALTER TABLE platform_message_templates ADD CONSTRAINT platform_message_templates_language_check
  CHECK (language IN ('en', 'hi', 'kn', 'te'));

ALTER TABLE admission_visits DROP CONSTRAINT admission_visits_consent_lang_check;
ALTER TABLE admission_visits ADD CONSTRAINT admission_visits_consent_lang_check
  CHECK (consent_lang IN ('en', 'hi', 'kn', 'te'));

-- ── 2. The platform's Telugu templates ──────────────────────────────────────────────────────────────────────────────

INSERT INTO platform_message_templates (id, key, language, body, variables, whatsapp_template_name, whatsapp_language)
VALUES
  (gen_random_uuid(), 'otp', 'te', '{code} మీ ZoCampus సైన్-ఇన్ కోడ్. దీన్ని ఎవరితోనూ పంచుకోవద్దు.', '{code}',
   'zocampus_otp', 'te'),
  (gen_random_uuid(), 'absent_alert', 'te',
   'ప్రియమైన తల్లిదండ్రులకు, {date} న గైర్హాజరుగా నమోదు చేయబడింది: {student_name}. ఇది మీకు తెలియకపోతే, దయచేసి పాఠశాలకు ఫోన్ చేయండి: {school}.',
   '{student_name,date,school}', NULL, NULL),
  (gen_random_uuid(), 'circular', 'te', '{school}: {title}. యాప్‌లో చదవండి: {link}', '{school,title,link}', NULL, NULL),
  (gen_random_uuid(), 'fee_reminder', 'te',
   '{school}: పాఠశాల ఫీజు {amount} బకాయి ఉంది: {students}. దయచేసి యాప్‌లో లేదా పాఠశాల కార్యాలయంలో చెల్లించండి: {link}',
   '{school,amount,students,link}', NULL, NULL)
ON CONFLICT (key, language) DO NOTHING;

-- ── 3. Every school's templates: a Telugu body where there is none ──────────────────────────────────────────────────
-- The same text as shared/message-templates.ts (a unit test keeps the two the same). Only a template whose English is
-- still the stock text gets the stock Telugu: a school that changed its English would otherwise get a Telugu that says
-- something else. Such a template stays without Telugu (the apps then offer no Telugu for it) until the office writes
-- one in Communication → Templates.

UPDATE message_templates m
   SET bodies = m.bodies || jsonb_build_object('te', t.te)
  FROM (VALUES
    ('tpl-absent',
     'Dear parent, {student_name} of Class {class} was marked absent today ({date}). If you did not expect this, please call the school office.',
     'ప్రియమైన తల్లిదండ్రులకు, తరగతి {class} విద్యార్థి {student_name} ఈరోజు ({date}) గైర్హాజరుగా నమోదయ్యారు. ఇది మీకు తెలియకపోతే, దయచేసి పాఠశాల కార్యాలయానికి ఫోన్ చేయండి.'),
    ('tpl-fee-reminder',
     'Dear parent, {due_amount} is due for {student_name} (Class {class}) on {due_date}. Pay from the Fees page in the app or at the school counter.',
     'ప్రియమైన తల్లిదండ్రులకు, విద్యార్థి: {student_name} (తరగతి {class}). {due_amount} రుసుము {due_date} లోగా చెల్లించాలి. యాప్‌లోని ఫీజు పేజీ నుండి లేదా పాఠశాల కౌంటర్ వద్ద చెల్లించండి.'),
    ('tpl-fee-receipt',
     'Thank you. We have received {due_amount} for {student_name} (Class {class}). Receipt {receipt_no} is on the Fees page of the app.',
     'ధన్యవాదాలు. {due_amount} అందింది. విద్యార్థి: {student_name} (తరగతి {class}). రసీదు {receipt_no} యాప్‌లోని ఫీజు పేజీలో ఉంది.'),
    ('tpl-monthly-report',
     'The {month} progress report for {student_name} (Class {class}) is ready. Open Learning → Reports in the app to read the class teacher''s remarks.',
     '{month} ప్రగతి నివేదిక సిద్ధంగా ఉంది. విద్యార్థి: {student_name} (తరగతి {class}). తరగతి ఉపాధ్యాయుల వ్యాఖ్యలు చదవడానికి యాప్‌లో Learning → Reports తెరవండి.'),
    ('tpl-ptm-invite',
     'Dear parent, the parent-teacher meeting for Class {class} is on {date}. Book a 15-minute slot with the class teacher from Inbox → Calendar in the app.',
     'ప్రియమైన తల్లిదండ్రులకు, తరగతి {class} తల్లిదండ్రులు-ఉపాధ్యాయుల సమావేశం {date} న జరుగుతుంది. యాప్‌లోని Inbox → Calendar నుండి తరగతి ఉపాధ్యాయులతో 15 నిమిషాల సమయాన్ని బుక్ చేసుకోండి.'),
    ('tpl-emergency',
     'Urgent: because of heavy rain, school closes early today. Please collect {student_name} from the main gate by 1:30 PM. School buses leave at 1:15 PM.',
     'అత్యవసరం: భారీ వర్షం కారణంగా ఈరోజు పాఠశాల త్వరగా మూసివేయబడుతుంది. దయచేసి మధ్యాహ్నం 1:30 లోపు ప్రధాన గేటు వద్ద నుండి మీ బిడ్డను తీసుకువెళ్లండి: {student_name}. పాఠశాల బస్సులు 1:15 కి బయలుదేరుతాయి.')
  ) AS t(key, en, te)
 WHERE m.key = t.key AND m.bodies->>'en' = t.en AND NOT (m.bodies ? 'te');
