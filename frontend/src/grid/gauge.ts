import type { Rectangle } from "@glideapps/glide-data-grid";
import type { ColumnInfo } from "../transport/types";
import { percentBad, percentWarn } from "./tones";

export interface Gauge {
  /** null is unavailable, distinct from an empty (0%) bar. Never clamp the underlying value. */
  percent: number | null;
}

/** Same percentage columns as the metric tones. Column identity survives header renames. */
export function metricGauge(text: string, column: ColumnInfo | undefined, enabled: boolean): Gauge | undefined {
  if (!enabled || column?.type !== "number" || !column.name.startsWith("%")) return;
  if (!text) return { percent: null };
  if (!/^\d+%$/.test(text)) return;
  const percent = Number(text.slice(0, -1));
  if (Number.isFinite(percent)) return { percent };
}

const bands = [
  { start: 0, end: percentWarn, color: "gauge-low" },
  { start: percentWarn, end: percentBad, color: "warn" },
  { start: percentBad, end: 100, color: "bad" },
];

/** Fixed color bands, including boundaries inside a segment in the five-segment layout. */
export function gaugeSegments(percent: number, count: number) {
  return Array.from({ length: count }, (_, i) => {
    const step = 100 / count;
    const start = i * step;
    const end = start + step;
    return {
      fill: Math.max(0, Math.min(1, (percent - start) / step)),
      bands: bands.filter((band) => band.start < end && band.end > start).map((band) => ({
        from: (Math.max(start, band.start) - start) / step,
        to: (Math.min(end, band.end) - start) / step,
        color: band.color,
      })),
    };
  });
}

/** Draws inside the caller's clip, using its font and foreground for the missing-value dash. */
export function drawGauge(ctx: CanvasRenderingContext2D, rect: Rectangle, gauge: Gauge, colors: Record<string, string>, pad: number, strike: boolean) {
  const right = rect.x + rect.width - pad;
  const y = rect.y + rect.height / 2;
  if (gauge.percent === null) {
    const width = ctx.measureText("—").width;
    ctx.fillText("—", right - width, y);
    if (strike) ctx.fillRect(right - width, y, width, 1);
    return;
  }
  // Reserve the overflow sign's space even below 100%, so equal columns have equal scales.
  const extra = ctx.measureText("+").width + 2;
  const width = Math.min(120, Math.max(1, rect.width - 2 * pad - extra));
  const x = right - extra - width;
  const height = Math.min(8, rect.height - 6);
  const count = width >= 100 ? 20 : width >= 30 ? 10 : 5;
  const gap = Math.min(1, width / (count * 3));
  const segmentWidth = (width - (count - 1) * gap) / count;
  const top = Math.round(y - height / 2);
  const pixel = 1 / window.devicePixelRatio;
  const snap = (n: number) => Math.round(n / pixel) * pixel;
  ctx.save();
  if (strike) ctx.globalAlpha = 0.5;
  for (const [i, segment] of gaugeSegments(gauge.percent, count).entries()) {
    const start = x + i * (segmentWidth + gap);
    const left = snap(start);
    const width = snap(start + segmentWidth) - left;
    ctx.fillStyle = colors["border"]!;
    segmentPath(ctx, left, top, width, height);
    ctx.fill();
    if (segment.fill > 0) {
      // Keep a tiny partial fill visible and its color crisp, even in narrow columns.
      const filled = Math.min(width, Math.max(pixel, snap(width * segment.fill)));
      ctx.save();
      segmentPath(ctx, left, top, filled, height);
      ctx.clip();
      for (const band of segment.bands) {
        if (segment.fill <= band.from) break;
        // Each later band paints over the previous one, with at least one pixel when reached.
        const offset = Math.max(0, Math.min(filled - pixel, snap(width * band.from)));
        ctx.fillStyle = colors[band.color]!;
        ctx.fillRect(left + offset, top, filled - offset, height);
      }
      ctx.restore();
    }
  }
  ctx.restore();
  if (gauge.percent > 100) {
    ctx.fillStyle = colors["bad"]!;
    ctx.fillText("+", right - extra + 2, y);
  }
  if (strike) {
    ctx.fillStyle = colors["deleted"]!;
    ctx.fillRect(x, y, right - x, 1);
  }
}

/** Subtle rounding on both the track and its partial fill; arcTo also works in older WebKit. */
function segmentPath(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number) {
  const radius = Math.min(1, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
}
