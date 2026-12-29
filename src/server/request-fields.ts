/**
 * Small combinators for parsing request payloads into the DTOs in `src/shared/`.
 *
 * `object<T>()` needs a parser for every key of `T`, optional ones included, so a
 * field added to a shared type fails the type check until the server handles it.
 * Failures are `ApiError`s with status 400.
 */
import { ApiError } from "./api-error";

/** Reads one value. `name` is the field name used in error messages. */
export type Parser<T> = (value: unknown, name: string) => T;

/** A parser for a whole payload, which needs no field name. */
export type ObjectParser<T> = (value: unknown, name?: string) => T;

type Shape<T> = { [K in keyof T]-?: Parser<T[K]> };

type RequiredChecks<T> = Partial<Record<keyof T & string, Parser<unknown>>>;

function invalid(message: string): never {
  throw new ApiError(400, "INVALID_REQUEST", message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbsent(value: unknown): value is undefined | null {
  return value === undefined || value === null;
}

/** Any JSON object. */
function anyObject(value: unknown): Record<string, unknown> {
  if (!isObject(value)) {
    throw new ApiError(400, "INVALID_BODY", "Request body must be an object.");
  }
  return value;
}

/** A key of the shared type that this endpoint does not accept. It is not read. */
const omitted: Parser<undefined> = () => undefined;

/**
 * An object with one parser per key, read in declaration order. `first` runs its
 * checks before any field is read, for requests where one problem has to be
 * reported ahead of the others.
 */
function object<T extends object>(shape: Shape<T>, first: RequiredChecks<T> = {}): ObjectParser<T> {
  return (value) => {
    const record = anyObject(value);
    for (const [key, check] of Object.entries(first) as [string, Parser<unknown>][]) {
      check(record[key], key);
    }
    const result: Record<string, unknown> = {};
    for (const [key, parse] of Object.entries(shape) as [string, Parser<unknown>][]) {
      if (parse !== omitted) {
        result[key] = parse(record[key], key);
      }
    }
    return result as T;
  };
}

/** A required string with content, trimmed. */
function string(value: unknown, name: string): string {
  if (isAbsent(value)) {
    invalid(`Missing required field "${name}".`);
  }
  if (typeof value !== "string" || !value.trim()) {
    invalid(`Field "${name}" must be a non-empty string.`);
  }
  return value.trim();
}

/** `undefined` when absent; otherwise a string with content, trimmed. */
function optionalString(value: unknown, name: string): string | undefined {
  return isAbsent(value) ? undefined : string(value, name);
}

/** `undefined` when absent or blank; otherwise the trimmed string. */
function blankableString(value: unknown, name: string): string | undefined {
  if (isAbsent(value)) {
    return undefined;
  }
  if (typeof value !== "string") {
    invalid(`Field "${name}" must be a string.`);
  }
  return value.trim() || undefined;
}

/** Like `string`, but `isValid` sees the value as sent, before it is trimmed. */
function checkedString(isValid: (sent: string) => boolean, message: string): Parser<string> {
  return (value, name) => {
    const parsed = string(value, name);
    if (!isValid(value as string)) {
      invalid(message);
    }
    return parsed;
  };
}

/** A string kept as sent, which may be empty. `label` names it in the error. */
function text(label: string): Parser<string> {
  return (value) => {
    if (typeof value !== "string") {
      invalid(`${label} must be a string.`);
    }
    return value;
  };
}

/** Rejects a parsed value that fails `isValid`. */
function refine<T>(parse: Parser<T>, isValid: (value: T) => boolean, message: string): Parser<T> {
  return (value, name) => {
    const parsed = parse(value, name);
    if (!isValid(parsed)) {
      invalid(message);
    }
    return parsed;
  };
}

/** A required string that is one of `values`. */
function oneOf<const V extends string>(values: readonly V[], message: string): Parser<V> {
  return (value, name) => {
    const parsed = string(value, name);
    return values.find((candidate) => candidate === parsed) ?? invalid(message);
  };
}

/** A whole number. */
function integer(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    invalid(`Field "${name}" must be an integer.`);
  }
  return value;
}

/** `undefined` when not sent (`null` is rejected); otherwise 1 to `max`. */
function optionalPositiveInteger(
  message: string,
  max = Number.POSITIVE_INFINITY,
): Parser<number | undefined> {
  return (value) => {
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > max) {
      invalid(message);
    }
    return value;
  };
}

/** `undefined` when not sent (`null` is rejected); otherwise a boolean. */
function optionalBoolean(message: string): Parser<boolean | undefined> {
  return (value) => {
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== "boolean") {
      invalid(message);
    }
    return value;
  };
}

/** True only for `true`; every other value is false, never an error. */
function flag(value: unknown): boolean {
  return value === true;
}

/** A required object, passed through as sent. */
function record(value: unknown, name: string): Record<string, unknown> {
  if (!isObject(value)) {
    invalid(`Field "${name}" must be an object.`);
  }
  return value;
}

/** `undefined` when absent; otherwise an object whose values are all strings. */
function optionalStringRecord(value: unknown, name: string): Record<string, string> | undefined {
  if (isAbsent(value)) {
    return undefined;
  }
  if (!isObject(value)) {
    invalid(`Field "${name}" must be an object.`);
  }
  if (Object.values(value).some((entry) => typeof entry !== "string")) {
    invalid(`Field "${name}" values must be strings.`);
  }
  return value as Record<string, string>;
}

/** An array, before any of its items are read. */
function anyArray(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) {
    invalid(`Field "${name}" must be an array.`);
  }
  return value;
}

/** An array whose items are read by the parser `item` returns for their index. */
function array<T>(item: (index: number) => Parser<T>): Parser<T[]> {
  return (value, name) =>
    anyArray(value, name).map((entry, index) => item(index)(entry, `${name}[${index}]`));
}

export const field = {
  anyArray,
  anyObject,
  array,
  blankableString,
  checkedString,
  flag,
  integer,
  object,
  omitted,
  oneOf,
  optionalBoolean,
  optionalPositiveInteger,
  optionalString,
  optionalStringRecord,
  record,
  refine,
  string,
  text,
};
