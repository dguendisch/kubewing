/**
 * Files read into an apply pane's text (open file…, or dropped on it): in
 * place of a text that holds nothing yet (blank, or comments only), else
 * after it, each a document of its own ("---" between them). Pure.
 */
export function addDocuments(text: string, files: string[]): string {
  const docs = files.map((f) => f.replace(/\s+$/, "")).filter((f) => f.trim());
  if (!docs.length) return text;
  const empty = text.split("\n").every((l) => !l.trim() || l.trim().startsWith("#"));
  return `${[...(empty ? [] : [text.replace(/\s+$/, "")]), ...docs].join("\n---\n")}\n`;
}
