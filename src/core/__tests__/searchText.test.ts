import { describe, expect, it } from "vitest";
import { cleanSearchText, normalizeSearchText } from "../searchText";

describe("normalizeSearchText", () => {
  it("is cleanSearchText without the capitals", () => {
    expect(cleanSearchText("Run **`pnpm test`**\n  Now")).toBe("Run pnpm test Now");
    expect(normalizeSearchText("Run **`pnpm test`**\n  Now")).toBe("run pnpm test now");
  });

  it("ignores case and surrounding space", () => {
    expect(normalizeSearchText("  Token Refresh ")).toBe("token refresh");
  });

  it("treats line breaks, tabs and wrapped indents as one space", () => {
    expect(normalizeSearchText("fix the\n  login\t\tpage")).toBe("fix the login page");
  });

  it("drops bold, italic and code marks so rendered text matches its source", () => {
    expect(normalizeSearchText("Run **`pnpm test`** *now*")).toBe("run pnpm test now");
  });

  it("drops heading marks but keeps # that belongs to a word", () => {
    expect(normalizeSearchText("Done.\n\n## Next steps\nsee #123 in C# code")).toBe(
      "done. next steps see #123 in c# code",
    );
  });

  it("keeps identifiers intact", () => {
    expect(normalizeSearchText("MAX_CONTENT_CHARS __init__")).toBe("max_content_chars __init__");
  });
});
