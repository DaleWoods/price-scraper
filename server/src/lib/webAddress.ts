/**
 * A web address, or null when it is anything else.
 *
 * These end up as links for people to press. One beginning "javascript:" would
 * run whatever follows it, as whoever pressed it.
 */
export function webAddress(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^https?:\/\//i.test(text) ? text : null;
}
