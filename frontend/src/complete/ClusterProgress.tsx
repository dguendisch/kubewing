import { useEffect, useState } from "react";
import { Spinner } from "../components/Spinner";
import { loadSteps, type LoadStep } from "./progress";
import { useCatalog, type CatalogState } from "./useCatalog";

/** Most clusters are there before this: nothing flashes up for them. */
const SHOW_AFTER_MS = 300;

const marks: Record<Exclude<LoadStep["state"], "active">, { icon: string; color: string }> = {
  done: { icon: "✓", color: "text-connected" },
  waiting: { icon: "○", color: "" },
  failed: { icon: "✕", color: "text-deleted" },
};

/** What a cluster being opened is busy with, step by step; nothing once it's loaded. */
export function ClusterProgress({ cat, note, className = "" }: { cat: CatalogState; note?: string; className?: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    setShown(false);
    if (!cat.loading) return;
    const t = setTimeout(() => setShown(true), SHOW_AFTER_MS);
    return () => clearTimeout(t);
  }, [cat.loading, cat.context]);
  if (!cat.loading || !shown) return null;
  return (
    <div role="group" aria-label="cluster progress" aria-busy className={`text-fg-muted ${className}`}>
      <ol className="flex flex-col gap-0.5">
        {loadSteps(cat).map((s) => (
          <li key={s.key} data-step={s.key} data-state={s.state} className="flex gap-2">
            <span aria-hidden className={`w-3 shrink-0 text-center ${s.state === "active" ? "" : marks[s.state].color}`}>
              {s.state === "active" ? <Spinner /> : marks[s.state].icon}
            </span>
            <div className="min-w-0 flex-1">
              <span className={`break-words ${s.state === "active" ? "text-fg" : ""}`}>
                {s.text}
                {s.state === "active" ? "…" : ""}
              </span>
              {s.detail ? <span className="ml-2 whitespace-nowrap tabular-nums">{s.detail}</span> : null}
              {s.percent === undefined ? null : (
                <div role="progressbar" aria-label={s.text} aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.percent} className="mt-1 h-1 overflow-hidden rounded bg-border">
                  <div className="h-full bg-accent transition-[width]" style={{ width: `${s.percent}%` }} />
                </div>
              )}
              {s.note ? <div className="text-changed">{s.note}</div> : null}
            </div>
          </li>
        ))}
      </ol>
      {note ? <div className="mt-1.5">{note}</div> : null}
    </div>
  );
}

/** The same in a pane that has nothing to show yet; opening: its cluster is being connected to right now. */
export function PaneProgress({ context, opening }: { context: string; opening?: boolean }) {
  return <ClusterProgress cat={useCatalog(context, true, opening)} className="w-96 max-w-full" />;
}
