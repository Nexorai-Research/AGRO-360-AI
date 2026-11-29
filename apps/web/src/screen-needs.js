// Some screens load shared lists that need a permission of their own. Sales, Purchases and Inventory cannot draw without the branches and warehouses, so a person who
// holds the screen's permission but not that one would only be told "not permitted". The screen says what is missing instead. The server still decides access.
const NEEDS = { sales: ['org.config.view'], purchase: ['org.config.view'], inventory: ['org.config.view'] };

export const missingNeeds = (path, perms) => (NEEDS[path] ?? []).filter((p) => !perms.includes(p));

/** Routes whose screen is missing a permission draw `explain` instead of their page; the rest are returned as they are. */
export const withScreenNeeds = (routes, perms, explain) => routes.map((r) => (missingNeeds(r.path, perms).length ? { ...r, page: explain } : r));
