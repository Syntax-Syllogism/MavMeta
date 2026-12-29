import { describe, expect, it } from "vitest";

import { field } from "./request-fields";

type Example = { name: string; note?: string; target: { id: string }; dryRun?: boolean };

const read = field.object<Example>({
  name: field.string,
  note: field.optionalString,
  target: field.object<{ id: string }>({ id: field.string }),
  dryRun: field.flag,
});

function errorOf(run: () => unknown) {
  try {
    run();
  } catch (error) {
    const { statusCode, code, message } = error as {
      statusCode: number;
      code: string;
      message: string;
    };
    return { statusCode, code, message };
  }
  throw new Error("Expected the parser to fail.");
}

const invalid = (message: string) => ({ statusCode: 400, code: "INVALID_REQUEST", message });

describe("request field parsers", () => {
  it("trims strings and drops keys the shape does not name", () => {
    expect(read({ name: " a ", target: { id: " b " }, dryRun: "yes", extra: 1 })).toEqual({
      name: "a",
      note: undefined,
      target: { id: "b" },
      dryRun: false,
    });
  });

  it.each([null, "text", [], 5])("rejects a %j payload or nested object", (value) => {
    const expected = {
      statusCode: 400,
      code: "INVALID_BODY",
      message: "Request body must be an object.",
    };
    expect(errorOf(() => read(value))).toEqual(expected);
    expect(errorOf(() => read({ name: "a", target: value }))).toEqual(expected);
  });

  it("names the field in missing and empty errors, in declaration order", () => {
    expect(errorOf(() => read({}))).toEqual(invalid('Missing required field "name".'));
    expect(errorOf(() => read({ name: "a", note: " " }))).toEqual(
      invalid('Field "note" must be a non-empty string.'),
    );
  });

  it("runs the `first` checks before any field", () => {
    const shape = { name: field.string, target: field.anyObject };
    type Pair = { name: string; target: Record<string, unknown> };

    expect(errorOf(() => field.object<Pair>(shape)({ target: 1 })).code).toBe("INVALID_REQUEST");
    expect(
      errorOf(() => field.object<Pair>(shape, { target: field.anyObject })({ target: 1 })).code,
    ).toBe("INVALID_BODY");
  });

  it("does not read omitted keys", () => {
    const readName = field.object<{ name: string; note?: string }>({
      name: field.string,
      note: field.omitted,
    });
    expect(readName({ name: "a", note: 7 })).toStrictEqual({ name: "a" });
  });

  it("accepts absent optional values but rejects null for typed flags and numbers", () => {
    const limit = field.optionalPositiveInteger("bad limit", 10);
    expect(limit(undefined, "limit")).toBeUndefined();
    expect(limit(10, "limit")).toBe(10);
    for (const value of [null, 0, 11, 1.5, "1"]) {
      expect(errorOf(() => limit(value, "limit"))).toEqual(invalid("bad limit"));
    }
    const bool = field.optionalBoolean("bad flag");
    expect(bool(undefined, "x")).toBeUndefined();
    expect(errorOf(() => bool(null, "x"))).toEqual(invalid("bad flag"));
    expect(field.blankableString("  ", "cursor")).toBeUndefined();
    expect(field.optionalStringRecord(null, "headers")).toBeUndefined();
    expect(errorOf(() => field.optionalStringRecord({ a: 1 }, "headers"))).toEqual(
      invalid('Field "headers" values must be strings.'),
    );
  });

  it("passes each item its index", () => {
    const items = field.array((index) => field.text(`files[${index}].source`));
    expect(items(["", " x "], "files")).toEqual(["", " x "]);
    expect(errorOf(() => items(["a", 1], "files"))).toEqual(
      invalid("files[1].source must be a string."),
    );
    expect(errorOf(() => items({}, "files"))).toEqual(invalid('Field "files" must be an array.'));
  });
});
