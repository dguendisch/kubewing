import type { Rectangle } from "@glideapps/glide-data-grid";

/** Go's activityMax: the level of an object's busiest time span. */
const maxLevel = 8;
const barWidth = 3;
const barGap = 1;
const textGap = 8;

/**
 * Where a CHANGES cell's bars start and its number ends: the bars at the
 * right edge, the number left of them. No bars (undefined) without any
 * activity's room: the number then ends at the right edge. Pure.
 */
export function changesBox(rect: { x: number; width: number }, pad: number, textWidth: number, bars: number): { textEnd: number; barsAt?: number } {
  const end = rect.x + rect.width - pad;
  const width = bars * (barWidth + barGap) - barGap;
  if (textWidth + textGap + width > rect.width - 2 * pad) return { textEnd: end };
  return { textEnd: end - width - textGap, barsAt: end - width };
}

/** A bar's height for its level (0: a line, so the time span shows). Pure. */
export function barHeight(level: number, max: number): number {
  return level <= 0 ? 1 : Math.max(2, Math.round((Math.min(level, maxLevel) / maxLevel) * max));
}

/**
 * A CHANGES cell: the number of updates (a dot for none) and when they came,
 * over the recording's time span, in the color of the timeline's ticks.
 * Draws inside the caller's clip, with its font.
 */
export function drawChanges(ctx: CanvasRenderingContext2D, rect: Rectangle, text: string, activity: number[] | undefined, colors: Record<string, string>, color: string, pad: number, strike: boolean) {
  if (!text) return; // not recorded
  const none = text === "0";
  const shown = none ? "·" : text;
  const levels = activity ?? [];
  const w = ctx.measureText(shown).width;
  // ten spans' room also without activity, so the numbers of all rows line up
  const box = changesBox(rect, pad, w, levels.length || 10);
  const y = rect.y + rect.height / 2;
  ctx.fillStyle = none ? colors["fg-muted"]! : color;
  ctx.fillText(shown, box.textEnd - w, y);
  if (strike) ctx.fillRect(box.textEnd - w, y, w, 1);
  if (box.barsAt === undefined || !levels.length) return;
  const max = rect.height - 8;
  const bottom = Math.round(rect.y + rect.height - 4);
  ctx.save();
  if (strike) ctx.globalAlpha = 0.5;
  levels.forEach((level, i) => {
    const h = barHeight(level, max);
    ctx.fillStyle = colors[level > 0 ? "changed" : "border"]!;
    ctx.fillRect(Math.round(box.barsAt!) + i * (barWidth + barGap), bottom - h, barWidth, h);
  });
  ctx.restore();
}
