import { describe, expect, it } from "vitest";
import { addDocuments } from "./applyText";

describe("addDocuments", () => {
  it("replaces a text without objects, joining files as documents", () => {
    expect(addDocuments("", ["a: 1\n", "b: 2\n\n"])).toBe("a: 1\n---\nb: 2\n");
    expect(addDocuments("# notes\n\n", ["a: 1"])).toBe("a: 1\n");
  });
  it("appends after a text with objects", () => {
    expect(addDocuments("kind: A\n\n", ["kind: B\n"])).toBe("kind: A\n---\nkind: B\n");
  });
  it("ignores empty files", () => {
    expect(addDocuments("kind: A\n", ["", "  \n"])).toBe("kind: A\n");
  });
});
