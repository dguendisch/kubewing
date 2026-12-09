import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { openTarget, switchPanePlane } from "../commands";
import { bridge } from "../store/store";
import { useConfig } from "../store/config";
import { loadLocation, locationKey, useLocations } from "../store/location";
import { neverUsed, type Location, type SafetyRule } from "../transport/types";
import { ruleColor } from "./safetyStyle";
import { locationParts, planeColor, planes, type Crumb } from "./location";
import { CellTooltip, type CellTooltipHandle } from "../grid/CellTooltip";

/** A pane's location (bridge.Location), fetched once per cluster and namespace. */
export function useLocation(cluster: string, namespace: string): Location | undefined {
  const l = useLocations((m) => m[locationKey(cluster, namespace)]);
  useEffect(() => {
    loadLocation(cluster, namespace, (c, ns) => bridge().location(c, ns));
  }, [cluster, namespace, l]);
  return l;
}

/**
 * The header's "where am I" on a Gardener cluster: landscape › seed › the
 * plane badge (shoot, control plane, seed, garden) and its name, then what a
 * seed is (managed, its shoot and host; unmanaged). A click on a part opens
 * that cluster in the pane, on the badge switches shoot ⇄ control plane (⌥⌘O).
 * Other clusters: their context name (fallback), as before.
 */
export function LocationCrumb({
  paneId,
  location,
  fallback,
  fallbackTitle,
  landscapeRule,
  safetyChip = true,
}: {
  paneId: string;
  location?: Location;
  fallback: string;
  fallbackTitle?: string;
  /** safety.label: landscape: the rule whose label the landscape crumb reads, as a chip. */
  landscapeRule?: SafetyRule;
  /** safety.chip: false: that label as its text in the rule's color, no chip. */
  safetyChip?: boolean;
}) {
  const parts = locationParts(location);
  if (!parts) {
    return (
      <span className="kw-text-lift min-w-[3ch] truncate text-fg-muted" style={{ flex: `0 ${shrinkFirst} auto` }} title={fallbackTitle ? `${fallback}\n${fallbackTitle}` : fallback}>
        {fallback}
      </span>
    );
  }
  return <Crumbs paneId={paneId} parts={landscapeRule ? labelLandscape(parts, landscapeRule, !safetyChip) : parts} context={fallback} />;
}

/**
 * The landscape crumb as the safety rule's chip: its label for text (the
 * landscape's name in its tooltip), its color, rounded as safety labels are;
 * plain (safety.chip: false), the label's text in that color alone.
 */
function labelLandscape(parts: NonNullable<ReturnType<typeof locationParts>>, rule: SafetyRule, plain: boolean): NonNullable<ReturnType<typeof locationParts>> {
  const [first, ...rest] = parts.before;
  if (!first) return parts;
  const g = location(first);
  return {
    ...parts,
    before: [{ ...first, text: rule.label ?? first.text, safety: rule, plain, title: `${g}${first.open ? ` · ${first.title}` : ""}${rule.readOnly ? " · read-only" : ""}` }, ...rest],
  };
}

const location = (c: Crumb) => c.open?.garden ?? c.text;

function Crumbs({ paneId, parts, context }: { paneId: string; parts: NonNullable<ReturnType<typeof locationParts>>; context: string }) {
  const planeChip = useConfig((c) => c.config?.config.plane?.chip !== false);
  const landscapeChip = useConfig((c) => c.config?.config.landscape?.chip !== false);
  const outer = useRef<HTMLSpanElement>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const least = useLeastWidth(ref);
  const compact = least.mode !== "full";
  const ancestors = least.mode === "parents" ? parts.before : least.mode === "landscape" ? parts.before.slice(0, 1) : [];
  const tooltip = useRef<CellTooltipHandle>(null);
  const detail = `${parts.title}\ncontext: ${context}`;
  const showTooltip = (e: React.MouseEvent<HTMLSpanElement> | React.FocusEvent<HTMLSpanElement>) => {
    const hint = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-location-tip]")?.dataset.locationTip : undefined;
    tooltip.current?.show(hint ? `${detail}\n\n${hint}` : detail, e.currentTarget.getBoundingClientRect());
  };
  useEffect(() => { tooltip.current?.hide(); }, [detail, least.mode]);
  useEffect(() => {
    const hide = () => tooltip.current?.hide();
    const ro = new ResizeObserver(hide);
    if (outer.current) ro.observe(outer.current);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
    };
  }, []);
  const { word, icon, badge, lift } = planes[parts.plane];
  const switchable = parts.plane === "shoot" || parts.plane === "controlPlane";
  const color = planeColor[parts.plane];
  return (
    /*
      As wide as its texts while the header has room; short of it, it gives way before the header's other
      items. Below its parts' least, keep the landscape and seed, then only the landscape, then dots.
      Inside, landscape and seed give way first, then the notes after the name, the name last, each down to a few
      letters; the badges, separators and the safety chip never.
    */
    <>
      <span
        ref={outer}
        aria-label="location"
        data-plane={parts.plane}
        className="relative min-w-[3ch] overflow-hidden whitespace-nowrap"
        style={{ flex: `0 ${shrinkFirst} auto` }}
        onMouseMove={showTooltip}
        onMouseLeave={() => tooltip.current?.leave()}
        onFocus={showTooltip}
        onBlur={() => tooltip.current?.leave()}
      >
        {/* Keep the parts laid out while collapsed, so their measured width and the flex basis stay stable. */}
        <span
          ref={ref}
          aria-hidden={compact || undefined}
          inert={compact}
          className={`flex items-center gap-1 ${compact ? "invisible" : ""}`}
          style={{ minWidth: least.all ?? 0 }}
        >
          {/* landscape and seed in a box of their own, which alone shrinks while it can: they give way wholly before the name does */}
          {parts.before.length ? (
            <span data-least="row" className="flex items-center gap-1" style={{ flex: `0 ${shrinkFirst} auto`, minWidth: least.before ?? 0 }}>
              {parts.before.map((c, i) => (
                <span key={i} className="contents">
                  <CrumbPart paneId={paneId} crumb={c} landscapeChip={i === 0 && landscapeChip} style={c.safety ? chip(c.safety, c.plain) : fit(c.text, beforeMin, 1)} />
                  <span data-least="fixed" className="kw-text-lift shrink-0 text-fg-muted">
                    ›
                  </span>
                </span>
              ))}
            </span>
          ) : null}
          <button
            type="button"
            data-least="fixed"
            aria-label={`plane ${word}`}
            data-location-tip={switchable ? `${word}: ⌥⌘O switches to the ${parts.plane === "shoot" ? "control plane" : "shoot"}` : word}
            disabled={!switchable}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => switchable && switchPanePlane(paneId)}
            // plane.chip: false keeps the icon, color and switch action without the chip's tint and border
            className={`shrink-0 leading-4 font-semibold ${planeChip ? "kw-chip kw-label rounded-md border px-1.5" : ""} ${switchable ? "cursor-pointer hover:brightness-125" : "cursor-default"}`}
            style={planeChip ? { color, borderColor: color, background: `color-mix(in srgb, ${color} 16%, transparent)` } : { color }}
          >
            {/* relative: raised without moving anything else */}
            <span aria-hidden className="relative" style={{ top: `-${lift}` }}>
              {icon}
            </span>{" "}
            {badge}
          </button>
          {parts.name ? (
            <span data-least="text" className="kw-text-lift truncate font-semibold" style={{ color, ...fit(parts.name, nameMin, 1) }}>
              {parts.name}
            </span>
          ) : null}
          {parts.after.map((c, i) => (
            <CrumbPart key={i} paneId={paneId} crumb={c} style={fit(c.text, afterMin, shrinkNext)} />
          ))}
        </span>
        {compact ? (
          <span className="absolute inset-0 flex items-center gap-1 text-fg-muted">
            {ancestors.map((c, i) => (
              <span key={i} className="contents">
                <CrumbPart paneId={paneId} crumb={c} landscapeChip={i === 0 && landscapeChip} style={c.safety ? chip(c.safety, c.plain) : fit(c.text, beforeMin, 1)} />
                <span className="kw-text-lift shrink-0">›</span>
              </span>
            ))}
            <span className="kw-text-lift shrink-0">...</span>
          </span>
        ) : null}
      </span>
      <CellTooltip ref={tooltip} label="location details" />
    </>
  );
}

/**
 * The breadcrumb's least width: what its parts can't give up, as the browser
 * lays them out. A text (data-least="text") its min-width, anything fixed
 * (data-least="fixed": badges, separators, the safety chip) its width, and
 * the gaps between all of them. Not the browser's min-content, which counts a
 * truncating text in full (the breadcrumb couldn't shrink), nor counted
 * letters (they came out short of badges' borders and glyphs, and the parts
 * spilled over what follows). The outer box can shrink further: drop the
 * current cluster, then the seed, then the landscape. Measure each remaining
 * ancestor plus its separator and the dots. Measured again whenever that box
 * or a part's size changes, never while hidden (a background tab: no width at all).
 */
type CrumbLayout = { all?: number; before?: number; mode: "full" | "parents" | "landscape" | "ellipsis" };

function useLeastWidth(ref: RefObject<HTMLSpanElement | null>): CrumbLayout {
  const [least, setLeast] = useState<CrumbLayout>({ mode: "full" });
  useLayoutEffect(() => {
    const el = ref.current;
    const outer = el?.parentElement;
    if (!el || !outer) return;
    // a row's least: its parts' (a row inside it counts as one part) and the gaps between them
    const row = (r: HTMLElement, limit = Infinity): number => {
      const parts = [...r.querySelectorAll<HTMLElement>("[data-least]")].filter((p) => p.parentElement?.closest("[data-least=row]") === (r.dataset.least === "row" ? r : null)).slice(0, limit);
      const gap = parseFloat(getComputedStyle(r).columnGap) || 0;
      let w = Math.max(0, parts.length - 1) * gap;
      for (const p of parts) w += p.dataset.least === "row" ? row(p) : p.dataset.least === "text" ? parseFloat(getComputedStyle(p).minWidth) || 0 : p.getBoundingClientRect().width;
      return w;
    };
    const measure = () => {
      if (el.getClientRects().length === 0) return; // hidden: keep the last
      const box = el.querySelector<HTMLElement>(":scope > [data-least=row]");
      const all = Math.ceil(row(el));
      const before = box ? Math.ceil(row(box)) : undefined;
      const available = outer.getBoundingClientRect().width + 0.5;
      const dots = parseFloat(getComputedStyle(outer).minWidth); // 3ch, in the current font
      const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
      const mode = available >= all ? "full"
        : box && available >= before! + gap + dots ? "parents"
        : box && available >= row(box, 2) + gap + dots ? "landscape"
        : "ellipsis";
      setLeast((old) => (old.all === all && old.before === before && old.mode === mode ? old : { all, before, mode }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(outer);
    for (const p of el.querySelectorAll("[data-least]")) ro.observe(p);
    return () => ro.disconnect();
  });
  return least;
}

/**
 * Who gives way first, as flex-shrink weights (shares of the shortage, in
 * proportion to weight × width): in the header the breadcrumb before other
 * flexible items; in it the landscape and seed box by far, then the
 * notes after the name, the name last. Whole numbers: weights that add up to
 * less than 1 shrink by that fraction of the shortage only.
 */
const shrinkFirst = 1000;
const shrinkNext = 30;

const beforeMin = 4;
const nameMin = 6;
const afterMin = 3;
const least = (text: string, min: number) => Math.min(min, text.length);

/**
 * A text that gives way to an ellipsis: as wide as its text while there's
 * room, shrinking by shrink, never below min letters (the font is monospace).
 */
const fit = (text: string, min: number, shrink: number): CSSProperties => ({
  flex: `0 ${shrink} auto`,
  minWidth: `${least(text, min)}ch`,
});

/** A safety label chip's look (see SafetyLabel), whole: it's the label, not a name to cut short. Plain: its text in the color alone. */
function chip(rule: SafetyRule, plain?: boolean): CSSProperties {
  const color = ruleColor(rule) ?? "var(--color-accent)";
  if (plain) return { flex: "none", color };
  return { flex: "none", color, borderColor: color, background: `color-mix(in srgb, ${color} 16%, transparent)` };
}

function CrumbPart({ paneId, crumb, style, landscapeChip = false }: { paneId: string; crumb: Crumb; style: CSSProperties; landscapeChip?: boolean }) {
  const target = crumb.open;
  const safety = crumb.safety ? `kw-label ${crumb.plain ? "" : "kw-chip rounded-md border px-1.5 "}leading-4 font-semibold hover:brightness-125` : "";
  // A safety label replacing the name keeps its own safety.chip setting and color.
  const landscape = landscapeChip && !crumb.safety;
  // (no label font: its least width counts the name's letters in ch)
  const decoration = landscape ? "kw-chip rounded-md border border-fg-muted bg-fg-muted/16 px-1.5 leading-4" : "";
  // Keep room for the minimum letters plus the chip's px-1.5 padding and border.
  const fitted = landscape ? { ...style, minWidth: `calc(${style.minWidth} + 0.75rem + 2px)` } : style;
  if (!target)
    return (
      <span data-least={crumb.safety ? "fixed" : "text"} aria-label={crumb.safety ? "context label" : undefined} data-location-tip={crumb.title} className={crumb.safety ? safety : `truncate ${landscape ? decoration : "kw-text-lift"} ${crumb.muted ? "text-fg-muted" : ""}`} style={fitted}>
        {crumb.text}
      </span>
    );
  return (
    <button
      type="button"
      data-least={crumb.safety ? "fixed" : "text"}
      data-location-tip={crumb.title}
      style={fitted}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void openTarget(paneId, { ...target, used: neverUsed, from: "jump", rule: { context: "", confirm: [] } }, crumb.text)}
      aria-label={crumb.safety ? "context label" : undefined}
      className={crumb.safety ? safety : `truncate text-left text-fg-muted ${landscape ? `${decoration} hover:brightness-125` : "kw-text-lift hover:text-fg hover:underline"}`}
    >
      {crumb.text}
    </button>
  );
}
