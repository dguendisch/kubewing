import { describe, expect, it } from "vitest";
import { insertAfter, newFieldKind, onBackspaceEmpty, replaceKind, shownFields, slashTarget, type Applied } from "./filterBarModel";

const none: Applied = { grep: "", find: "", labels: "", cel: "" };

describe("shownFields", () => {
  it("is empty without filters or focus", () => expect(shownFields([], none)).toEqual([]));
  it("shows the focused empty field", () => expect(shownFields([], none, "labels")).toEqual(["labels"]));
  it("keeps the order added, filters set elsewhere after it canonically", () => {
    const applied = { ...none, cel: "x", grep: "a", find: "b" };
    expect(shownFields(["cel"], applied)).toEqual(["cel", "find", "grep"]);
  });
  it("drops emptied fields that aren't focused", () => {
    expect(shownFields(["grep", "cel"], { ...none, cel: "x" })).toEqual(["cel"]);
    expect(shownFields(["grep", "cel"], { ...none, cel: "x" }, "grep")).toEqual(["grep", "cel"]);
  });
});

describe("newFieldKind", () => {
  it("starts with grep", () => expect(newFieldKind([], none)).toBe("grep"));
  it("takes the first mode not in use", () => expect(newFieldKind(["grep", "find"], { ...none, grep: "a", find: "b" })).toBe("labels"));
  it("reuses a shown field that's still empty", () => expect(newFieldKind(["cel", "grep"], { ...none, cel: "x" })).toBe("grep"));
  it("none once all four hold a filter", () => expect(newFieldKind(["grep", "find", "labels", "cel"], { grep: "a", find: "b", labels: "c", cel: "d" })).toBeUndefined());
});

describe("order edits", () => {
  it("keeps a cycled field's place", () => expect(replaceKind(["cel"], ["cel", "grep"], "grep", "find")).toEqual(["cel", "find"]));
  it("inserts after the current field", () => expect(insertAfter(["cel", "grep"], "cel", "find")).toEqual(["cel", "find", "grep"]));
});

describe("onBackspaceEmpty and slashTarget", () => {
  it("goes to the field before, else after, else none", () => {
    expect(onBackspaceEmpty(["grep", "cel"], "cel")).toBe("grep");
    expect(onBackspaceEmpty(["grep", "cel"], "grep")).toBe("cel");
    expect(onBackspaceEmpty(["grep"], "grep")).toBeUndefined();
  });
  it("refocuses the last used field", () => {
    expect(slashTarget([], undefined)).toBe("grep");
    expect(slashTarget(["cel", "find"], "cel")).toBe("cel");
    expect(slashTarget(["cel", "find"], "labels")).toBe("find");
  });
});
