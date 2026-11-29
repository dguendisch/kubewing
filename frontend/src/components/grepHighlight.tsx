import type { Range } from "./grep";

/** Render the same matched ranges as the canvas table in DOM views. */
export function highlightGrep(text: string, ranges: Range[] = []) {
  if (!ranges.length) return text;
  let end = 0;
  const parts = ranges.map(([from, to]) => {
    const before = text.slice(end, from); end = to;
    return <span key={from}>{before}<mark className="bg-match/45 text-inherit">{text.slice(from, to)}</mark></span>;
  });
  return <>{parts}{text.slice(end)}</>;
}
