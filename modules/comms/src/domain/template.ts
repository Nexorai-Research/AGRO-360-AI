import { DomainError } from '#kernel';

// Template rendering. A template is plain text with {{name}} placeholders; nothing in it is ever executed. Values are inserted in ONE pass (a value that itself contains
// {{x}} stays text), control characters are removed, and a missing required variable stops the message before it is queued.

export interface TemplateVariable {
  name: string;
  required: boolean;
}
export const MAX_VALUE_LENGTH = 200;
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]{0,39})\s*\}\}/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const fail = (field: string, message: string): never => {
  throw new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
};

/** The placeholder names used in a text, in order of first use. */
export function placeholdersOf(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]!))];
}

/** A template version must declare every placeholder it uses, and declare nothing it does not use; English is required. */
export function validateTemplate(bodies: Record<string, string | null | undefined>, variables: TemplateVariable[]): void {
  if (!bodies.en || bodies.en.trim() === '') fail('bodies.en', 'the English text is required');
  const declared = new Set<string>();
  for (const v of variables) {
    if (!NAME.test(v.name)) fail('variables', `"${v.name}" is not a valid variable name`);
    if (declared.has(v.name)) fail('variables', `"${v.name}" is declared twice`);
    declared.add(v.name);
  }
  for (const [lang, text] of Object.entries(bodies)) {
    if (text == null) continue;
    if (!['en', 'hi', 'mr'].includes(lang)) fail('bodies', `"${lang}" is not a supported language`);
    if (text.length > 1000) fail(`bodies.${lang}`, 'is longer than 1000 characters');
    for (const p of placeholdersOf(text)) if (!declared.has(p)) fail(`bodies.${lang}`, `uses {{${p}}} which is not declared`);
  }
}

/** Picks the customer's language (English when there is no translation) and fills the variables. Returns the text and the language really used. */
export function renderTemplate(
  bodies: Record<string, string | null | undefined>,
  variables: TemplateVariable[],
  values: Record<string, string | number>,
  language: string,
): { body: string; language: string } {
  const usedLang = bodies[language] ? language : 'en';
  const text = bodies[usedLang] as string;
  const declared = new Map(variables.map((v) => [v.name, v]));
  for (const v of variables)
    if (v.required && (values[v.name] === undefined || String(values[v.name]).trim() === '')) fail('variables', `${v.name} is required`);
  for (const k of Object.keys(values)) if (!declared.has(k)) fail('variables', `${k} is not a variable of this template`);
  const body = text.replace(PLACEHOLDER, (_m, name: string) => {
    const raw = values[name];
    if (raw === undefined) return '';
    const s = String(raw).replace(CONTROL, '').trim();
    if (s.length > MAX_VALUE_LENGTH) fail('variables', `${name} is longer than ${MAX_VALUE_LENGTH} characters`);
    return s;
  });
  return { body, language: usedLang };
}
