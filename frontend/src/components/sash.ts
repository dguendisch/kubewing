import { useUI } from "../store/store";
import { activeTab } from "../store/state";

type Rect = { left: number; top: number; right: number; bottom: number };

/** One pane from each of the two views adjacent to a dockview sash (a view may itself be a split). */
export function sashPanes(target: EventTarget): [string, string] | undefined {
  if (!(target instanceof HTMLElement) || !target.classList.contains("dv-sash")) return;
  const sashes = target.parentElement;
  const views = sashes?.parentElement?.querySelector(":scope > .dv-view-container")?.children;
  if (!sashes || !views) return;
  const i = [...sashes.children].indexOf(target);
  const before = views[i]?.querySelector<HTMLElement>("section[data-pane]")?.dataset.pane;
  const after = views[i + 1]?.querySelector<HTMLElement>("section[data-pane]")?.dataset.pane;
  return before && after ? [before, after] : undefined;
}

/**
 * The color a divider (dockview's sash) takes while hovered or dragged: that of
 * the pane frames along it when they agree, else the focused pane's frame (the
 * accent or a safety rule's color: the one that stands out along the seam, and
 * the same from whichever side the pointer comes, also with focus following the
 * mouse), else the frame of the pane above or left of it (the first one, if there
 * are several on that side). The sash overlaps those frames, so it reads as the
 * frame thickened.
 */
export function sashColor(vertical: boolean, sash: Rect, panes: { rect: Rect; color: string; focused?: boolean }[]): string | undefined {
  const seam = vertical ? (sash.left + sash.right) / 2 : (sash.top + sash.bottom) / 2;
  const tol = Math.max(vertical ? sash.right - sash.left : sash.bottom - sash.top, 2);
  const along = (r: Rect) => (vertical ? r.top < sash.bottom && r.bottom > sash.top : r.left < sash.right && r.right > sash.left);
  const start = (r: Rect) => (vertical ? r.top : r.left);
  const touching = (end: (r: Rect) => number) =>
    panes.filter((p) => along(p.rect) && Math.abs(end(p.rect) - seam) <= tol).sort((a, b) => start(a.rect) - start(b.rect));
  const before = touching((r) => (vertical ? r.right : r.bottom));
  const after = touching((r) => (vertical ? r.left : r.top));
  const all = [...before, ...after];
  if (!all.length) return undefined;
  if (all.every((p) => p.color === all[0]!.color)) return all[0]!.color;
  return (all.find((p) => p.focused) ?? before[0] ?? all[0]!).color;
}

/** On hover over a sash of the dock in `host`: paints it in its panes' frame color (see sashColor). */
export function paintSash(target: EventTarget, host: HTMLElement | null) {
  if (!host || !(target instanceof HTMLElement) || !target.classList.contains("dv-sash")) return;
  // a horizontal split view lays its views side by side: its sashes are vertical
  const vertical = !!target.closest(".dv-split-view-container")?.classList.contains("dv-horizontal");
  const focused = activeTab(useUI.getState()).focused;
  const panes = [...host.querySelectorAll<HTMLElement>("section[data-pane]")].map((el) => ({
    rect: el.getBoundingClientRect(),
    color: getComputedStyle(el).borderTopColor,
    focused: el.dataset.pane === focused,
  }));
  const c = sashColor(vertical, target.getBoundingClientRect(), panes);
  if (c) target.style.setProperty("--dv-active-sash-color", c);
  else target.style.removeProperty("--dv-active-sash-color");
}
