import { describe, expect, it } from "vitest";

import { validateMemberName } from "./metadata-name";

describe("validateMemberName", () => {
  it.each([
    "MyClass",
    "My_Object_1",
    "ObjectApi.FieldApi",
    "1StartsWithNumber",
    "Bad Name",
    "Obj/Field",
    "Obj.Field.TooManySegments",
    "Sales/Regional/ByMonth",
    "Account-Account Layout",
    "System Administrator",
    "Account-Sales %26 Marketing (v2)",
    "pkg__Custom.Record_1",
    "  Sales/ByMonth  ",
  ])("accepts the listed name %s", (name) => {
    expect(validateMemberName(name)).toBe(true);
  });

  it.each([
    "",
    "   ",
    "*",
    "Sales/*",
    "Bad<Name",
    "Bad>Name",
    "Bad\u0000Name",
    "Bad\nName",
    "../etc",
    "a/../b",
    "a/..",
    "/root",
    "MyClass\n",
    "\tMyClass",
    " /root",
    "a/.. ",
    `${"a".repeat(512)} `,
  ])("rejects %j", (name) => {
    expect(validateMemberName(name)).toBe(false);
  });

  it("accepts a name of exactly 512 characters", () => {
    expect(validateMemberName("a".repeat(512))).toBe(true);
  });

  it("rejects an over-long name", () => {
    expect(validateMemberName("a".repeat(513))).toBe(false);
  });
});
