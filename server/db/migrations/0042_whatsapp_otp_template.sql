-- WhatsApp sign-in codes (Dec 2026; docs/superpowers/specs/2026-12-05-whatsapp-otp-design.md). The platform's `otp`
-- template (0016) goes on WhatsApp as Meta's Authentication template zocampus_otp, in the parent's language: English,
-- Hindi and Kannada. Data only, and harmless before the switch-on: a WhatsApp name is read only when a WhatsApp
-- provider is wired (WHATSAPP_PROVIDER=meta, approved, production). A language Meta has not approved yet answers
-- error 132001 and the adapter retries once in English (server/src/messaging/meta-whatsapp.ts).
-- The DLT id stays NULL (no SMS provider). Forward-only: never edit this file once merged.

UPDATE platform_message_templates
   SET whatsapp_template_name = 'zocampus_otp',
       whatsapp_language = language
 WHERE key = 'otp' AND language IN ('en', 'hi', 'kn');
