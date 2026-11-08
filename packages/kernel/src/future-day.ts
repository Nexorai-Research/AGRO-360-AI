/**
 * True when a business date (YYYY-MM-DD) has not happened yet. One day of slack so a branch that is ahead of UTC (India is UTC+5:30) can still book "today"
 * in the first hours of its day. Used for dates that describe something that already happened (a receipt, a return, an as-on date).
 */
export const isFutureDay = (date: string): boolean => date > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
