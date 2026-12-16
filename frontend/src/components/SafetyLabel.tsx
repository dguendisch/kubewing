import type { SafetyRule } from "../transport/types";
import { ruleColor } from "./safetyStyle";

/**
 * A safety rule's label (PROD, LIVE) as a rounded chip: a light tint, border
 * and text in the rule's color. Plain (safety.chip: false on a landscape's
 * label): its text in the rule's color alone. Untitled where a hover card of
 * its own says what it is (the clusters dialog's lines).
 */
export function SafetyLabel({ rule, named = true, plain = false, titled = true }: { rule?: SafetyRule; named?: boolean; plain?: boolean; titled?: boolean }) {
  if (!rule?.label) return null;
  const color = ruleColor(rule) ?? "var(--color-accent)";
  return (
    <span
      // named on its own (pane header, lists); in a heading its text is part of the heading's name
      aria-label={named ? "context label" : undefined}
      title={titled ? `safety rule for ${rule.context}${rule.readOnly ? ": read-only" : ""}` : undefined}
      className={`kw-label shrink-0 leading-4 font-semibold ${plain ? "" : "kw-chip rounded-md border px-1.5"}`}
      style={plain ? { color } : { color, borderColor: color, background: `color-mix(in srgb, ${color} 16%, transparent)` }}
    >
      {rule.label}
    </span>
  );
}
