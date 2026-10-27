/**
 * A case-insensitive pattern matching `text` anywhere, taken literally: what a user types in a
 * search box never acts as a regular expression.
 */
export const containsPattern = (text: string): RegExp =>
  new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
