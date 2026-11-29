// What a new product takes over from its category. The server applies the same category rule when the form sends nothing.

/** The "Batch required" and "Expiry required" boxes as the chosen category wants them. */
export const categoryTracking = (category) => ({ batchTracked: !!category?.batchRequired, expiryTracked: !!category?.expiryRequired });
