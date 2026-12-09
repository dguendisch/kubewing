import { useConfig } from "../store/config";
import type * as S from "../store/state";
import { resourceLabel } from "./tabTitle";

/** The resource type: an accent chip (resource.chip: false for plain text), its plural in bold; the qualified name on hover. */
export function ResourceName({ pane }: { pane: Pick<S.PaneState, "spec" | "type" | "ambiguous"> }) {
  const r = resourceLabel(pane);
  const chip = useConfig((c) => c.config?.config.resource?.chip !== false);
  return (
    <span aria-label="resource" className={`truncate text-accent ${chip ? "kw-chip kw-label min-w-[calc(3ch+0.75rem+2px)] rounded-md border border-accent bg-accent/16 px-1.5 leading-4" : "kw-text-lift min-w-[3ch]"}`}>
      <span className="font-semibold">{r.name}</span>
      {r.group}
    </span>
  );
}
