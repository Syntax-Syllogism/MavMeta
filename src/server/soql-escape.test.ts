import { describe, expect, it } from "vitest";

import { escapeSoqlLikePattern, escapeSoqlString } from "./soql-escape";
import { xmlEscape } from "./xml";

describe("SOQL escaping", () => {
  it("escapes backslashes before quotes, so a value cannot close its literal", () => {
    expect(escapeSoqlString("O'Brien")).toBe("O\\'Brien");
    expect(escapeSoqlString("\\' OR Id != '")).toBe("\\\\\\' OR Id != \\'");
  });

  it("leaves LIKE wildcards alone in a plain string", () => {
    expect(escapeSoqlString("50%_off")).toBe("50%_off");
  });

  it("also escapes wildcards in a LIKE pattern", () => {
    expect(escapeSoqlLikePattern("50%_o'ff\\")).toBe("50\\%\\_o\\'ff\\\\");
  });
});

describe("xmlEscape", () => {
  it("escapes markup characters and quotes, without escaping its own entities", () => {
    expect(xmlEscape(`<a b="c" d='e'>&`)).toBe("&lt;a b=&quot;c&quot; d=&apos;e&apos;&gt;&amp;");
  });
});
