// Platform configuration rules (M03): which form fields and menu entries a franchise may configure, and the document-library file rules.
// Pure functions: no database, no clock except where passed in.
import { DomainError, UI_LANGUAGES } from '#kernel';

export const LANGUAGES = UI_LANGUAGES;
export type Language = (typeof LANGUAGES)[number];

export interface FieldDef {
  /** English label (also the default shown). */
  label: string;
  /** The field is always shown and always required: a franchise cannot hide it or make it optional. */
  locked?: boolean;
  /** Can never be made optional (but may be hidden only if not locked). */
  alwaysRequired?: boolean;
}

/**
 * Field registry (UC: field-level configuration). A field that is not listed here cannot be configured, so a typo or a made-up field is refused instead of
 * silently stored. Add a screen here when its form starts honouring the configuration.
 */
export const FIELD_REGISTRY: Readonly<Record<string, Readonly<Record<string, FieldDef>>>> = {
  'users.create': {
    fullName: { label: 'Full name', locked: true },
    username: { label: 'Username', locked: true },
    mobile: { label: 'Mobile', locked: true },
    email: { label: 'Email' },
    roleIds: { label: 'Roles', locked: true },
    allBranches: { label: 'Access to all branches' },
    branchIds: { label: 'Branches' },
  },
  'users.edit': {
    fullName: { label: 'Full name', locked: true },
    email: { label: 'Email' },
    roleIds: { label: 'Roles', locked: true },
    allBranches: { label: 'Access to all branches' },
    branchIds: { label: 'Branches' },
  },
  'customers.create': {
    name: { label: 'Name', locked: true },
    mobile: { label: 'Mobile', locked: true },
    altMobile: { label: 'Alternate mobile' },
    villageId: { label: 'Village (from the master)' },
    village: { label: 'Village (if not in the master)' },
    categoryId: { label: 'Category' },
    language: { label: 'Preferred language' },
    gstin: { label: 'GSTIN (business customers)' },
    sharedMobile: { label: 'This phone is shared by family members' },
    promo: { label: 'Agrees to offers and greetings by SMS' },
  },
  'documents.upload': {
    title: { label: 'Title', locked: true },
    category: { label: 'Category' },
    expiresOn: { label: 'Expiry date' },
    notes: { label: 'Notes' },
  },
};

export interface MenuDef {
  label: string;
  order: number;
}
/** Menu registry: only the name and order of these entries can be changed. There is no way to hide one (access decides that). */
export const MENU_REGISTRY: Readonly<Record<string, MenuDef>> = {
  home: { label: 'Home', order: 10 },
  account: { label: 'My account', order: 20 },
  users: { label: 'Users', order: 30 },
  roles: { label: 'Roles & permissions', order: 40 },
  security: { label: 'Security centre', order: 50 },
  'audit-log': { label: 'Audit trail', order: 60 },
  documents: { label: 'Documents', order: 70 },
  products: { label: 'Products', order: 80 },
  inventory: { label: 'Inventory', order: 90 },
  purchase: { label: 'Purchases', order: 100 },
  sales: { label: 'Sales', order: 110 },
  settings: { label: 'Settings', order: 120 },
  'import-history': { label: 'Import history', order: 130 },
  configuration: { label: 'Configuration', order: 140 },
  customers: { label: 'Customers', order: 150 },
  collections: { label: 'Collections', order: 160 },
  complaints: { label: 'Complaints', order: 170 },
  territories: { label: 'Villages & territories', order: 180 },
  'customer-tools': { label: 'Customer tools', order: 190 },
  engagement: { label: 'Engagement', order: 200 },
};

const err = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function parseLabels(v: unknown, path: string): Record<string, string> {
  if (v === undefined || v === null) return {};
  if (!isObj(v)) throw err(path, 'must be an object of language -> text');
  const out: Record<string, string> = {};
  for (const [k, raw] of Object.entries(v)) {
    if (!(LANGUAGES as readonly string[]).includes(k))
      throw err(`${path}.${k}`, 'is not a supported language (English or one of the 22 scheduled languages of India)');
    if (typeof raw !== 'string') throw err(`${path}.${k}`, 'must be text');
    const t = raw.trim();
    if (t.length > 80) throw err(`${path}.${k}`, 'must be at most 80 characters');
    if (t) out[k] = t;
  }
  return out;
}
function parseOrder(v: unknown, path: string): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 999) throw err(path, 'must be a whole number between 0 and 999');
  return v;
}

export interface FieldPatch {
  field: string;
  visible?: boolean | null;
  required?: boolean | null;
  labels: Record<string, string>;
  sortOrder?: number | null;
}
export function parseFieldConfig(screen: string, body: unknown): FieldPatch[] {
  const registry = FIELD_REGISTRY[screen];
  if (!registry) throw err('screen', 'is not a configurable screen');
  if (!isObj(body) || !Array.isArray(body.fields)) throw err('fields', 'must be a list');
  if (body.fields.length > 100) throw err('fields', 'at most 100 entries');
  const seen = new Set<string>();
  return body.fields.map((raw, i) => {
    const p = `fields[${i}]`;
    if (!isObj(raw)) throw err(p, 'must be an object');
    const field = raw.field;
    if (typeof field !== 'string' || !(field in registry)) throw err(`${p}.field`, 'is not a configurable field of this screen');
    if (seen.has(field)) throw err(`${p}.field`, 'is listed twice');
    seen.add(field);
    const def = registry[field]!;
    for (const k of ['visible', 'required'] as const) {
      const v = raw[k];
      if (v !== undefined && v !== null && typeof v !== 'boolean') throw err(`${p}.${k}`, 'must be true, false or null');
    }
    const visible = raw.visible as boolean | null | undefined;
    const required = raw.required as boolean | null | undefined;
    if (def.locked && (visible === false || required === false)) throw err(`${p}.field`, `"${def.label}" is always shown and required and cannot be changed`);
    if (def.alwaysRequired && required === false) throw err(`${p}.required`, `"${def.label}" is always required`);
    if (visible === false && required === true) throw err(`${p}.required`, 'a hidden field cannot be required');
    const patch: FieldPatch = { field, labels: parseLabels(raw.labels, `${p}.labels`) };
    if (visible !== undefined) patch.visible = visible;
    if (required !== undefined) patch.required = required;
    const so = parseOrder(raw.sortOrder, `${p}.sortOrder`);
    if (so !== undefined) patch.sortOrder = so;
    return patch;
  });
}

export interface MenuPatch {
  key: string;
  labels: Record<string, string>;
  sortOrder?: number | null;
}
export function parseMenuConfig(body: unknown): MenuPatch[] {
  if (!isObj(body) || !Array.isArray(body.items)) throw err('items', 'must be a list');
  if (body.items.length > 100) throw err('items', 'at most 100 entries');
  const seen = new Set<string>();
  return body.items.map((raw, i) => {
    const p = `items[${i}]`;
    if (!isObj(raw)) throw err(p, 'must be an object');
    const key = raw.key;
    if (typeof key !== 'string' || !(key in MENU_REGISTRY)) throw err(`${p}.key`, 'is not a menu entry');
    if (seen.has(key)) throw err(`${p}.key`, 'is listed twice');
    seen.add(key);
    if ('visible' in raw || 'hidden' in raw) throw err(`${p}.visible`, 'menu entries cannot be hidden: access decides what a user sees');
    const patch: MenuPatch = { key, labels: parseLabels(raw.labels, `${p}.labels`) };
    const so = parseOrder(raw.sortOrder, `${p}.sortOrder`);
    if (so !== undefined) patch.sortOrder = so;
    return patch;
  });
}

// ---- document library ------------------------------------------------------------------------------------------------------------------------
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
export const DOCUMENT_CATEGORIES = ['GENERAL', 'LICENCE', 'CERTIFICATE', 'CONTRACT', 'INVOICE', 'COMPLIANCE', 'OTHER'] as const;
export const EXPIRING_SOON_DAYS = 30;

interface Kind {
  type: string;
  exts: string[];
  matches: (b: Uint8Array) => boolean;
}
const starts = (b: Uint8Array, sig: number[]): boolean => sig.every((x, i) => b[i] === x);
const KINDS: Kind[] = [
  { type: 'application/pdf', exts: ['pdf'], matches: (b) => starts(b, [0x25, 0x50, 0x44, 0x46, 0x2d]) },
  { type: 'image/png', exts: ['png'], matches: (b) => starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { type: 'image/jpeg', exts: ['jpg', 'jpeg'], matches: (b) => starts(b, [0xff, 0xd8, 0xff]) },
  {
    type: 'application/vnd.openxmlformats-officedocument',
    exts: ['docx', 'xlsx'],
    matches: (b) => starts(b, [0x50, 0x4b, 0x03, 0x04]),
  },
  { type: 'application/x-ole-storage', exts: ['doc', 'xls'], matches: (b) => starts(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) },
  { type: 'text/csv', exts: ['csv'], matches: (b) => !b.subarray(0, 4096).includes(0) },
];
const EXT_TYPE: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
};

/** The type comes from the file's own bytes and must agree with its extension - a renamed executable is refused. */
export function sniffDocument(filename: string, bytes: Uint8Array): { contentType: string } {
  const ext = filename.includes('.') ? filename.slice(filename.lastIndexOf('.') + 1).toLowerCase() : '';
  const kind = KINDS.find((k) => k.exts.includes(ext));
  if (!kind) throw err('filename', 'must be a PDF, Word, Excel, CSV, JPG or PNG file');
  if (bytes.length === 0) throw err('content', 'the file is empty');
  if (bytes.length > MAX_DOCUMENT_BYTES) throw err('content', `the file is larger than ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB`);
  if (!kind.matches(bytes)) throw err('content', 'the file content does not match its extension');
  return { contentType: EXT_TYPE[ext]! };
}

export type DocumentStatus = 'ACTIVE' | 'EXPIRING_SOON' | 'EXPIRED' | 'INACTIVE';
/** Status comes from the expiry date and the active flag; `today` is the business date (YYYY-MM-DD). */
export function documentStatus(active: boolean, expiresOn: string | null, today: string): DocumentStatus {
  if (!active) return 'INACTIVE';
  if (!expiresOn) return 'ACTIVE';
  if (expiresOn < today) return 'EXPIRED';
  const days = (Date.parse(expiresOn) - Date.parse(today)) / 86_400_000;
  return days <= EXPIRING_SOON_DAYS ? 'EXPIRING_SOON' : 'ACTIVE';
}

export interface DocumentInput {
  title: string;
  category: (typeof DOCUMENT_CATEGORIES)[number];
  expiresOn: string | null;
  notes: string | null;
  filename: string;
  bytes: Uint8Array;
  contentType: string;
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function decodeFile(body: Record<string, unknown>): { filename: string; bytes: Uint8Array; contentType: string } {
  const filename = typeof body.filename === 'string' ? body.filename.trim() : '';
  if (!filename || filename.length > 200 || /[\\/\0]/.test(filename)) throw err('filename', 'is required (no folder path, at most 200 characters)');
  if (typeof body.contentBase64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.contentBase64)) throw err('contentBase64', 'must be the file as base64');
  const bytes = new Uint8Array(Buffer.from(body.contentBase64, 'base64'));
  return { filename, bytes, ...sniffDocument(filename, bytes) };
}

export function parseDocumentUpload(body: unknown): DocumentInput {
  if (!isObj(body)) throw err('body', 'must be an object');
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 200) throw err('title', 'is required (at most 200 characters)');
  const category = body.category === undefined ? 'GENERAL' : body.category;
  if (typeof category !== 'string' || !(DOCUMENT_CATEGORIES as readonly string[]).includes(category)) throw err('category', 'is not a known category');
  let expiresOn: string | null = null;
  if (body.expiresOn !== undefined && body.expiresOn !== null && body.expiresOn !== '') {
    if (typeof body.expiresOn !== 'string' || !DATE_RE.test(body.expiresOn) || Number.isNaN(Date.parse(body.expiresOn)))
      throw err('expiresOn', 'must be a date (YYYY-MM-DD)');
    expiresOn = body.expiresOn;
  }
  let notes: string | null = null;
  if (body.notes !== undefined && body.notes !== null && body.notes !== '') {
    if (typeof body.notes !== 'string' || body.notes.length > 1000) throw err('notes', 'must be text of at most 1000 characters');
    notes = body.notes.trim();
  }
  return { title, category: category as DocumentInput['category'], expiresOn, notes, ...decodeFile(body) };
}

export function parseDocumentReplace(body: unknown): { filename: string; bytes: Uint8Array; contentType: string } {
  if (!isObj(body)) throw err('body', 'must be an object');
  return decodeFile(body);
}
