/** Escapes a value for use inside a single-quoted SOQL string literal. */
export function escapeSoqlString(value: string): string {
  // Backslashes first, so the ones added for quotes are not doubled.
  return value.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
}

/** Like `escapeSoqlString`, and also matches `%` and `_` literally in a `LIKE` pattern. */
export function escapeSoqlLikePattern(value: string): string {
  return escapeSoqlString(value).replace(/[%_]/g, (match) => `\\${match}`);
}
