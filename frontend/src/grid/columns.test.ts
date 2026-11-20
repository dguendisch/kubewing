import { expect, test } from "vitest";
import { columnTitle, renameColumn } from "./columns";
import { cellChoices, initialCell } from "./cells";

test("renames keep column identities, preserve case, and can be reset", () => {
  let titles = renameColumn({}, "CONDITION: APIServerAvailable", " API server ");
  titles = renameColumn(titles, "NAME", "Cluster");
  expect(columnTitle("CONDITION: APIServerAvailable", titles)).toBe("API server");
  expect(columnTitle("NAME", titles)).toBe("Cluster");
  expect(columnTitle("AGE", titles)).toBe("AGE");
  titles = renameColumn(titles, "NAME", "NAME");
  expect(columnTitle("NAME", titles)).toBe("NAME");
  expect(renameColumn(titles, "CONDITION: APIServerAvailable", "  ")).toEqual({});
});

test("copy-cell labels follow renames while selection follows the original column", () => {
  const choices = cellChoices([{ cells: ["shoot", "True"] }], [{ name: "NAME" }, { name: "CONDITION: APIServerAvailable" }], 0,
    { NAME: "Cluster", "CONDITION: APISERVERAVAILABLE": "API server" });
  expect(choices.map((c) => c.label)).toEqual(["whole row", "Cluster", "API server"]);
  expect(initialCell(choices, "CONDITION: APIServerAvailable")).toBe(2);
  expect(choices[2]?.text).toBe("True");
  // Duplicate display names still identify separate columns.
  const duplicates = cellChoices([{ cells: ["a", "b"] }], [{ name: "A" }, { name: "B" }], 0, { A: "Same", B: "Same" });
  expect(initialCell(duplicates, "B")).toBe(2);
});
