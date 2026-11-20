/** Names identify sources, sorting and widths. Titles change only what users see. */
export function columnTitle(name: string, titles?: Record<string, string>): string {
  return titles?.[name.toUpperCase()] ?? name;
}

/** Empty or original text restores the original name; preserve user capitalization. */
export function renameColumn(titles: Record<string, string>, name: string, value: string): Record<string, string> {
  const next = { ...titles };
  const title = value.trim();
  if (!title || title === name) delete next[name.toUpperCase()];
  else next[name.toUpperCase()] = title;
  return next;
}
