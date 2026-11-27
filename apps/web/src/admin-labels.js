// Plain words for the codes the administration screens receive. Pure; the code itself stays available beside or behind the words.

const SHORT = { hr: 'HR', ai: 'AI', pos: 'POS', gst: 'GST', mfa: 'two-step sign-in', otp: 'OTP', api: 'API', kyc: 'KYC' };
const words = (s) =>
  String(s ?? '')
    .split(/[._\s-]+/)
    .filter(Boolean)
    .map((w) => SHORT[w.toLowerCase()] ?? w.toLowerCase())
    .join(' ');
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** "identity.user.access.update" -> "User access update": the first part only says which module wrote it. */
export function actionLabel(code) {
  const parts = String(code ?? '').split('.');
  return capital(words(parts.length > 2 ? parts.slice(1).join(' ') : parts.join(' ')));
}

/** "franchise_admin" -> "Franchise Admin", "hr_manager" -> "HR Manager". */
export const roleLabel = (key) =>
  String(key ?? '')
    .split('_')
    .filter(Boolean)
    .map((w) => SHORT[w] ?? capital(w))
    .join(' ');

const FORMS = { 'users.create': 'Add user', 'users.edit': 'Edit user', 'customers.create': 'Add customer', 'documents.upload': 'Upload document' };
/** The name of a configurable form. */
export const formLabel = (id) => FORMS[id] ?? capital(words(id));

/** The branches a person is limited to, by name: the first two and how many more. */
export function branchLabel(user, names) {
  if (user.allBranches) return 'All branches';
  const ids = user.branchIds ?? [];
  if (!ids.length) return 'None (no access)';
  const known = ids.map((id) => names?.get(id)).filter(Boolean);
  if (!known.length) return `${ids.length} assigned`;
  const shown = known.slice(0, 2).join(', ');
  return ids.length > 2 ? `${shown} +${ids.length - 2} more` : shown;
}
