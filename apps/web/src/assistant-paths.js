// Which API reads the assistant's `get` tool may make. Kept in its own plain module (no browser code) so the browser tool (assistant-tools.js) and the assistant evals
// (scripts/evals) apply exactly the same rule: a path the model writes that this refuses would fail for the person too.

/** Reads the model may do: these areas only, never documents, printouts, photos, shares or file contents. */
export const READ_OK =
  /^\/(reports|sales|inventory|alerts|customers|products|complaints|crm|receipts|procurement|branches|warehouses|users|credit|collections|catalogue|settings|agri|ai|me)(\/|\?|$)/;
export const READ_NO = /(\/print|\/content|\/photos|\/documents|\/access-log|\/share|\.\.|\/\/|:|\|#)/;

/** true when the assistant may GET this path (it must start with / and be in an allowed area). */
export function readAllowed(path) {
  const p = String(path ?? '');
  return p.startsWith('/') && READ_OK.test(p) && !READ_NO.test(p);
}
