/**
 * Languages the application itself (menus, headings, a user's own preference, configurable screen and menu labels) can be shown in: English plus the 22 languages of
 * the Eighth Schedule of the Constitution of India. This is NOT the list of languages customers receive messages in - SMS / WhatsApp templates, statements and
 * consent wording exist only in English, Hindi and Marathi, and those modules keep their own, shorter lists.
 */
export const UI_LANGUAGES = [
  'en', // English
  'hi', // Hindi
  'bn', // Bengali
  'te', // Telugu
  'mr', // Marathi
  'ta', // Tamil
  'ur', // Urdu
  'gu', // Gujarati
  'kn', // Kannada
  'ml', // Malayalam
  'or', // Odia
  'pa', // Punjabi
  'as', // Assamese
  'mai', // Maithili
  'sat', // Santali
  'ks', // Kashmiri
  'ne', // Nepali
  'sd', // Sindhi
  'kok', // Konkani
  'doi', // Dogri
  'mni', // Manipuri (Meitei)
  'brx', // Bodo
  'sa', // Sanskrit
] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];
