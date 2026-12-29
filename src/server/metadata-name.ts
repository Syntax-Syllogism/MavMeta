const UNSAFE_MEMBER_CHARACTERS = /[\p{Cc}<>*]/u;
const MAX_MEMBER_NAME_LENGTH = 512;

/**
 * The one component name rule, for retrieve, compare, delete and deploy. Names
 * include folder paths and spaces (`Sales/ByMonth`, `Account-Account Layout`).
 * `*` is rejected because it would select every component of the type. Callers
 * that write a name into a manifest must XML-escape it.
 *
 * Pass the name as received. Length and control characters are checked on it
 * untrimmed, and the path rules on its trimmed form, which callers use.
 */
export function validateMemberName(name: string): boolean {
  const trimmed = name.trim();
  return (
    trimmed.length > 0 &&
    name.length <= MAX_MEMBER_NAME_LENGTH &&
    !UNSAFE_MEMBER_CHARACTERS.test(name) &&
    !trimmed.startsWith("/") &&
    !trimmed.split("/").includes("..")
  );
}
