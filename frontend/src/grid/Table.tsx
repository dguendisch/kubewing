import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  DataEditor,
  GridCellKind,
  type DataEditorRef,
  type DrawCellCallback,
  type DrawHeaderCallback,
  type GridCell,
  type GridColumn,
  type GridMouseEventArgs,
  type GridSelection,
  type Item,
  type Rectangle,
  type Theme,
  CompactSelection,
  blend,
} from "@glideapps/glide-data-grid";
import "@glideapps/glide-data-grid/dist/index.css";
import { rowLocators } from "../actions/anchor";
import { useConfig } from "../store/config";
import { font, fontStack, gridHeights, unligate } from "../store/font";
import { style, type Style } from "../store/style";
import { bridge, paneData, useColumns, useUI } from "../store/store";
import { clockRendered, layout, toHex, withAlpha, type ColorToken } from "./cells";
import { barBox, decor, drawMarker, drawReadyBar, textInset } from "./decor";
import { columnTitle } from "./columns";
import { drawGauge, metricGauge } from "./gauge";
import { drawChanges } from "./changes";
import { CellTooltip, type CellTooltipHandle } from "./CellTooltip";
import { PinnedCards, type PinnedCardsHandle, type PinSource } from "./PinnedCards";
import { grepRanges, parseGrep, type Range } from "../components/grep";
import { metricSummary } from "../components/nodeExporterForm";
import { columnMove, nowOf, rowAt, type PaneData } from "./rowcache";
import { boundaryAt, charAt, current, selectIn, setTextSel, shownRange, textStart, useTextSel, wordAt, type TextSel } from "./textsel";
import type { ColumnInfo, RowData } from "../transport/types";

/** Reads a theme token (CSS variable) so the canvas uses the same palette as the DOM. */
function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim();
}

function gridTheme(s: Style): Partial<Theme> {
  // Glide joins headerFontStyle and fontFamily into one font: a trailing comma puts the label font first in the list
  const header = s.labelFont ? `${fontStack(s.labelFont, "")},` : "";
  const metal = s.surface === "metal";
  return {
    bgCell: token("bg"),
    bgCellMedium: token("bg-elev"),
    bgHeader: token(metal ? "metal" : "bg-elev"),
    bgHeaderHasFocus: token(metal ? "metal" : "bg-hover"),
    bgHeaderHovered: token(metal ? "metal" : "bg-hover"),
    textDark: token("fg"),
    textMedium: token("fg-muted"),
    textLight: token("fg-muted"),
    textHeader: token(metal ? "metal-fg" : "fg-muted"),
    borderColor: token("border"),
    horizontalBorderColor: "transparent",
    accentColor: token("accent"),
    accentLight: withAlpha(token("accent"), 0.18), // not color-mix(): Glide can't blend it, see withAlpha
    fontFamily: font().family,
    baseFontStyle: `${font().size}px`,
    headerFontStyle: `600 ${font().size - 1}px${header ? ` ${header}` : ""}`,
    cellHorizontalPadding: 8,
    ...(s.corners === "round" ? {} : { roundingRadius: 0 }),
  };
}

const colorVar: Record<ColorToken, string> = {
  fg: "fg",
  fgMuted: "fg-muted",
  added: "added",
  deleted: "deleted",
  changed: "changed",
  ok: "ok",
  warn: "warn",
  bad: "bad",
};

interface Props {
  serverId: string;
  /** The pane's applied grep stage: its terms are highlighted in the cells. */
  grep: string;
  /** The pane's full-YAML search: its terms are highlighted in the MATCH column. */
  find?: string;
  selected: number;
  focused: boolean;
  /** An object is open over the table: its pinned cards hide. */
  covered?: boolean;
  /** In the past: the row to bring into view once the table shows that moment (RFC 3339). */
  reveal?: { at: string; row: number };
  /** Resource type (pods, deployments.apps): its dragged column widths apply, and a drag saves them. */
  type?: string;
  onSelect: (row: number) => void;
  /** ⇧-click (range: from the anchor to the row) or ⌘-click (toggle the row) on a row: marks it for an action on many rows. */
  onMark?: (row: number, how: "range" | "toggle") => void;
  /** Right-click on a cell: select its row and open its context menu at (x, y) in the viewport; column = the cell's. */
  onContextMenu?: (row: number, x: number, y: number, column: string | undefined) => void;
  /** Right-click on the header. */
  onHeaderMenu?: () => void;
  /** A header dragged to another column's place (shown column indices). */
  /** A header drag (indices among the resource's columns); resolves false when nothing was saved. */
  onColumnMoved?: (from: number, to: number) => Promise<boolean>;
  /** The sorted column, if any (PaneSpec.sort): its header shows the direction. */
  sort?: { column: string; desc: boolean };
  /** A click on a header (not its resize edge): sort by that column. */
  onSort?: (column: string) => void;
}

/** A column's width until it's dragged: NAME wide (and growing), ages and metric numbers narrow. */
export function defaultWidth(c: ColumnInfo): number {
  if (c.name === "NAME") return 260;
  if (c.type === "age") return 70;
  if (metricWidths[c.name] !== undefined) return metricWidths[c.name]!;
  if (c.name.startsWith("CONDITION: ") || c.name.startsWith("CONSTRAINT: ")) return c.name.length * 8 + 28;
  return 120;
}

// kubectl top's columns ("1200m", "512.0Mi", "100%") and the nodes' allocated ones: as wide as their header and values
const metricWidths: Record<string, number> = { CPU: 64, MEM: 72, "%CPU": 60, "%MEM": 60, "%CPU/R": 68, "%CPU/L": 68, "%MEM/R": 68, "%MEM/L": 68, "%CPU REQ": 80, "%CPU LIM": 80, "%MEM REQ": 84, "%MEM LIM": 84, "%EPH REQ": 80, "%EPH LIM": 80, PODS: 56, "%PODS": 64, CHANGES: 112 };

/** How long after the last resize step the widths are saved (a drag fires one per mouse move). */
const saveWidthsAfter = 300;

/**
 * Live table. Data flows bridge → paneData → updateCells (no React render).
 * Only visible rows (+ overscan) are requested from Go.
 */
export function Table({ serverId, grep, find, selected, focused, covered = false, reveal, type, onSelect, onMark, onContextMenu, onHeaderMenu, onColumnMoved, sort, onSort }: Props) {
  const ref = useRef<DataEditorRef>(null);
  const gauges = useConfig((s) => s.config?.config.metrics?.gauges ?? "segments");
  const data = useRef<PaneData>(paneData.get(serverId));
  const refreshTooltip = useRef<(show?: boolean) => void>(() => {});
  const refreshPins = useRef<() => void>(() => {});
  const [, force] = useReducer((x: number) => x + 1, 0);
  // the columns the grid was last rendered with: a frame may bring other columns (the MATCH column
  // coming or going with the full-YAML search) before the re-render, and the grid has only these
  const drawn = useRef(0);
  // the canvas can't use CSS variables: re-read the tokens whenever the theme changes
  const themeGen = useConfig((s) => s.themeGen);
  const { theme, colors, heights, ligatures, look } = useMemo(() => {
    void themeGen;
    const colors: Record<string, string> = {};
    for (const v of [...Object.values(colorVar), "hidden", "match", "accent", "marked", "border", "gauge-low", "bg", "metal", "metal-fg"]) colors[v] = token(v);
    const look = style();
    return { theme: gridTheme(look), colors, heights: gridHeights(font().size), ligatures: font().ligatures, look };
  }, [themeGen]);

  // grep highlights: ranges per row, cached by RowData (a new frame brings new objects for changed rows)
  const terms = useMemo(() => parseGrep(grep).filter((t) => !t.not), [grep]);
  const findTerms = useMemo(() => parseGrep(find ?? "").filter((t) => !t.not), [find]);
  const ranges = useMemo(() => new WeakMap<object, Range[][]>(), [terms, findTerms]);
  const rangesOf = (row: RowData): Range[][] => {
    let r = ranges.get(row);
    if (!r) {
      // the grep matches the row without the MATCH column, whose cell shows where the search hit, and CHANGES' counts
      const cols = data.current.columns;
      const hits = grepRanges(row.cells.filter((_, i) => !cols[i]?.find && !cols[i]?.changes), terms);
      let n = 0;
      r = row.cells.map((cell, i) => (cols[i]?.find ? grepRanges([cell], findTerms)[0]! : cols[i]?.changes ? [] : hits[n++]!));
      ranges.set(row, r);
    }
    return r;
  };
  // Repaint even unchanged rows after a grep or gauge preference change.
  useEffect(() => {
    const d = data.current;
    const n = Math.min(d.columns.length, drawn.current);
    ref.current?.updateCells(d.order.flatMap((_, i) => Array.from({ length: n }, (_, c) => ({ cell: [c, d.offset + i] as Item }))));
    refreshTooltip.current();
  }, [ranges, gauges]);

  // lets overlays (context menu) anchor to a row; see actions/anchor.ts
  useEffect(() => {
    const header = heights.header;
    rowLocators.set(serverId, {
      row: (i) => {
        const b = ref.current?.getBounds(0, i);
        return b && { x: b.x, y: b.y, width: b.width, height: b.height };
      },
      viewport: () => {
        const b = ref.current?.getBounds();
        return b && { x: b.x, y: b.y + header, width: b.width, height: b.height - header };
      },
    });
    return () => void rowLocators.delete(serverId);
  }, [serverId, heights.header]);

  // subscribe to frames; repaint only damaged cells, re-render only on shape changes
  useEffect(() => {
    data.current = paneData.get(serverId);
    force();
    return paneData.subscribe(serverId, (d) => {
      const prev = data.current;
      data.current = d;
      refreshTooltip.current();
      refreshPins.current();
      if (prev.columns !== d.columns || prev.total !== d.total || prev.status !== d.status) {
        force();
        return;
      }
      const cells: { cell: Item }[] = [];
      for (let i = 0; i < d.order.length; i++) {
        const key = d.order[i]!;
        const row = d.offset + i;
        if (prev.order[row - prev.offset] !== key || prev.rows.get(key) !== d.rows.get(key)) {
          for (let c = 0; c < d.columns.length; c++) cells.push({ cell: [c, row] });
        }
      }
      if (cells.length) ref.current?.updateCells(cells);
    });
  }, [serverId]);

  // age and restarts columns are rendered client-side (against nowOf); repaint them once per second (in the past they stand still)
  useEffect(() => {
    const ageCols = data.current.columns.flatMap((c, i) => (clockRendered(c) ? [i] : []));
    if (!ageCols.length || data.current.status.at) return;
    const id = setInterval(() => {
      const d = data.current;
      ref.current?.updateCells(d.order.flatMap((_, i) => ageCols.map((c) => ({ cell: [c, d.offset + i] as Item }))));
    }, 1000);
    return () => clearInterval(id);
  });

  const scrolledKey = useRef<string>(undefined);
  useEffect(() => {
    const key = rowAt(data.current, selected)?.key;
    // in the past, a step that moves the selected row (others came or went above it) doesn't scroll to it: reveal does, to what changed
    const moved = !!data.current.status.at && key !== undefined && key === scrolledKey.current;
    scrolledKey.current = key;
    if (focused && !moved) ref.current?.scrollTo(0, selected, "vertical");
  }, [selected, focused]);
  // after every render: the timeline may come before the frame of its moment, or after
  const revealed = useRef<string>(undefined);
  const resized = useRef<ResizeObserver>(undefined);
  useEffect(() => {
    if (reveal && reveal.at !== data.current.status.at) return;
    if (revealed.current === reveal?.at) return;
    revealed.current = reveal?.at;
    if (!reveal) return;
    const show = () => ref.current?.scrollTo(0, reveal.row, "vertical");
    show();
    // going into the past, the timeline takes more room than the status line: the grid's canvas gets
    // smaller only after this scroll, which went by its size before, leaving the row below its edge
    resized.current?.disconnect();
    const canvas = grid.current?.querySelector("canvas");
    if (!canvas) return;
    const o = (resized.current = new ResizeObserver(show));
    o.observe(canvas);
    setTimeout(() => o.disconnect(), 1000);
  });

  // text selection in a cell (textsel.ts): repaint the cells it leaves and enters
  const textSel = useTextSel((s) => s[serverId]);
  const shownSel = useRef<TextSel | undefined>(undefined);
  useEffect(() => {
    const damage = (s: TextSel | undefined) => {
      if (!s) return;
      const d = data.current;
      const i = d.order.indexOf(s.key);
      const c = d.columns.findIndex((x) => x.name === s.column);
      if (i >= 0 && c >= 0 && c < drawn.current) ref.current?.updateCells([{ cell: [c, d.offset + i] }]);
    };
    damage(shownSel.current);
    damage(textSel);
    shownSel.current = textSel;
  }, [textSel]);
  useEffect(() => () => setTextSel(serverId, undefined), [serverId]);
  // another row selected (j/k, a click on another row): the selection goes
  useEffect(() => {
    const s = useTextSel.getState()[serverId];
    if (s && rowAt(data.current, selected)?.key !== s.key) setTextSel(serverId, undefined);
  }, [selected, serverId]);

  /**
   * The cell under a viewport point and the text as drawn there: where the text
   * starts and a measure for its prefixes (the canvas font). Hit-tests the grid
   * by its cell bounds, as Glide doesn't expose its own for plain mouse events.
   */
  const measureCtx = useRef<CanvasRenderingContext2D | null>(null);
  // a text drag stays in its cell's row: Glide's own drag selection would select the rows it crosses
  const dragging = useRef(false);
  // a ⇧- or ⌘-click marks rows: the cursor goes where onMark puts it, not where Glide's selection would
  const marking = useRef(false);
  const measurer = () => {
    measureCtx.current ??= document.createElement("canvas").getContext("2d");
    const ctx = measureCtx.current!;
    ctx.font = `${theme.baseFontStyle} ${theme.fontFamily}`;
    return (s: string) => ctx.measureText(s).width;
  };
  const hit = (clientX: number, clientY: number) => {
    const d = data.current;
    for (let i = 0; i < d.order.length; i++) {
      const row = d.offset + i;
      const rb = ref.current?.getBounds(0, row);
      if (!rb || clientY < rb.y || clientY >= rb.y + rb.height) continue;
      for (let col = 0; col < d.columns.length; col++) {
        const b = ref.current?.getBounds(col, row);
        if (!b || clientX < b.x || clientX >= b.x + b.width) continue;
        const r = rowAt(d, row);
        if (!r) return undefined;
        const l = layout(r, col, d.columns[col], nowOf(d), d.columns);
        const measure = measurer();
        const x = clientX - textStart(b, measure(l.text), l.align, textInset(l, look, theme.cellHorizontalPadding ?? 8));
        return { row, col, r, text: l.text, x, measure };
      }
    }
    return undefined;
  };

  // Custom column sources, condition details or the full text of a clipped cell. A separate
  // overlay updates while the pointer is still, without re-rendering the grid.
  const tooltip = useRef<CellTooltipHandle>(null);
  const gaugeTip = useRef(false);
  const hovered = useRef<{ col: number; column: string; bounds: Rectangle } & (
    { kind: "header" } | { kind: "cell"; row: number; key: string }
  )>(undefined);
  const modalOpen = () => useUI.getState().overlay?.kind === "clusters";
  const clearTooltip = () => {
    hovered.current = undefined;
    gaugeTip.current = false;
    tooltip.current?.hide();
  };
  const leaveTooltip = () => {
    // Keep a detail popover's source while the pointer crosses into it; gauge hints end here.
    if (gaugeTip.current) hovered.current = undefined;
    gaugeTip.current = false;
    tooltip.current?.leave();
  };
  refreshTooltip.current = (show = false) => {
    let tip = "";
    let gauge = false;
    const h = hovered.current;
    if (h) {
      const d = data.current;
      const column = d.columns[h.col];
      if (!column || column.name !== h.column) return clearTooltip();
      if (h.kind === "header") {
        tip = column.nodeExporter ? metricSummary(column.nodeExporter) : column.path ?? column.expr ?? "";
      } else {
        const row = rowAt(d, h.row);
        if (row?.key !== h.key) return clearTooltip();
        const text = layout(row, h.col, column, nowOf(d)).text;
        if (metricGauge(text, column, gauges)) {
          gauge = true;
          tip = `${column.name}: ${text || "unavailable"}`;
          if (row.tooltips?.[h.col]) tip += `\n${row.tooltips[h.col]}`;
        } else {
          tip = row.tooltips?.[h.col] ?? "";
          if (!tip && text && measurer()(text) > h.bounds.width - 2 * (theme.cellHorizontalPadding ?? 8)) tip = text;
        }
      }
    }
    const switched = gaugeTip.current !== gauge;
    gaugeTip.current = gauge;
    if (tip && h) {
      const options = { interactive: !gauge, pinnable: !gauge && h.kind === "cell" };
      if (show || switched) tooltip.current?.show(tip, h.bounds, options);
      else tooltip.current?.update(tip, h.bounds, options);
    } else if (show) tooltip.current?.leave();
    else tooltip.current?.hide();
  };
  // Pinned cards: a cell's details kept open, following its row and column through new frames.
  const pins = useRef<PinnedCardsHandle>(null);
  const grid = useRef<HTMLDivElement>(null);
  const pinAnchor = useRef<HTMLElement | null>(null);
  const pinText = (d: PaneData, { key, column }: PinSource) => {
    const col = d.columns.findIndex((c) => c.name === column);
    const row = d.rows.get(key);
    if (col < 0 || !row) return undefined;
    return row.tooltips?.[col] || layout(row, col, d.columns[col]!, nowOf(d)).text;
  };
  refreshPins.current = () => {
    const d = data.current;
    pins.current?.refresh((s) => pinText(d, s));
  };
  const pin = (at: DOMRect) => {
    const h = hovered.current;
    if (h?.kind !== "cell") return;
    const d = data.current;
    const source = { key: h.key, column: h.column };
    const text = pinText(d, source);
    if (text === undefined) return;
    const name = d.columns.findIndex((c) => c.name === "NAME");
    const row = d.rows.get(h.key);
    const title = `${(name >= 0 && row?.cells[name]) || h.key} · ${h.column}`;
    pinAnchor.current = grid.current?.parentElement ?? null;
    pins.current?.pin(source, title, text, at);
    hovered.current = undefined;
  };
  const onItemHovered = (args: GridMouseEventArgs) => {
    if (modalOpen()) return clearTooltip();
    if (args.kind !== "cell" && args.kind !== "header") return leaveTooltip();
    if (tooltip.current?.interacting()) return;
    const [col, row] = args.location;
    const d = data.current;
    const column = d.columns[col];
    if (!column) return clearTooltip();
    const source = { col, column: column.name, bounds: args.bounds };
    if (args.kind === "header") {
      hovered.current = { ...source, kind: "header" };
    } else {
      const r = rowAt(d, row);
      if (!r) return clearTooltip();
      hovered.current = { ...source, kind: "cell", row, key: r.key };
    }
    refreshTooltip.current(true);
  };
  useEffect(() => {
    // A resized or scrolled window changes the anchor even without a new cell hover.
    window.addEventListener("resize", clearTooltip);
    window.addEventListener("blur", clearTooltip);
    return () => {
      window.removeEventListener("resize", clearTooltip);
      window.removeEventListener("blur", clearTooltip);
    };
  }, []);
  useEffect(() => { clearTooltip(); pins.current?.clear(); }, [serverId]);
  // The cluster dialog is modal: the table under it shows no hover cards meanwhile.
  useEffect(() => useUI.subscribe((s, prev) => {
    if (s.overlay !== prev.overlay && modalOpen()) clearTooltip();
  }), []);

  // mousedown on a cell: 2 clicks select a word, 3 the cell; a drag from a single click a range
  const onMouseDown = (e: React.MouseEvent) => {
    clearTooltip();
    if (e.button !== 0) return;
    const h = hit(e.clientX, e.clientY);
    if (!h) return;
    // ⇧ / ⌘: marks rows (Glide's own selection change is ignored for it, see marking)
    if (onMark && (e.shiftKey || e.metaKey)) {
      marking.current = true;
      setTextSel(serverId, undefined);
      return onMark(h.row, e.shiftKey ? "range" : "toggle");
    }
    const cols = data.current.columns;
    // A gauge has no character positions (nor a CHANGES cell its number at the edge). A double-click still selects its whole numeric value.
    if (metricGauge(h.text, cols[h.col], gauges) || cols[h.col]?.changes) {
      return setTextSel(serverId, e.detail >= 2 ? selectIn(h.r, cols, h.col, "all") : undefined);
    }
    if (e.detail >= 3) return setTextSel(serverId, selectIn(h.r, cols, h.col, "all"));
    if (e.detail === 2) {
      const w = wordAt(h.text, charAt(h.text, h.x, h.measure));
      // between words (or an empty cell): nothing; an age or restarts cell is selected whole
      return setTextSel(serverId, w || clockRendered(cols[h.col]) ? selectIn(h.r, cols, h.col, w ?? "all") : undefined);
    }
    setTextSel(serverId, undefined);
    const from = boundaryAt(h.text, h.x, h.measure);
    const start = { x: e.clientX, y: e.clientY };
    const move = (m: MouseEvent) => {
      if (!dragging.current && Math.abs(m.clientX - start.x) < 3 && Math.abs(m.clientY - start.y) < 3) return; // a click, not a drag
      dragging.current = true;
      const rect = ref.current?.getBounds(h.col, h.row);
      if (!rect) return;
      // the drag stays in the cell it started in: x is clamped into it
      const l = layout(h.r, h.col, cols[h.col], nowOf(data.current), cols);
      const x = Math.max(rect.x, Math.min(m.clientX, rect.x + rect.width)) - textStart(rect, h.measure(h.text), l.align, textInset(l, look, theme.cellHorizontalPadding ?? 8));
      const to = boundaryAt(h.text, x, h.measure);
      setTextSel(serverId, selectIn(h.r, cols, h.col, [Math.min(from, to), Math.max(from, to)]));
    };
    const up = () => {
      dragging.current = false;
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("mouseup", up, true);
    };
    window.addEventListener("mousemove", move, true);
    window.addEventListener("mouseup", up, true);
  };

  // widths: the type's saved ones, under the ones of a drag not saved yet
  const saved = useColumns((c) => (type ? c.types[type]?.widths : undefined));
  const titles = useColumns((c) => (type ? c.types[type]?.titles : undefined));
  const [dragged, setDragged] = useState<Record<string, number>>({});
  const save = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(save.current), []);
  const widths = { ...saved, ...dragged };
  const onColumnResize = (column: string, width: number) => {
    const next = { ...dragged, [column]: width };
    setDragged(next);
    clearTimeout(save.current);
    if (!type) return;
    save.current = setTimeout(() => {
      // the push (onColumns) brings them back as saved: the local ones go once it did (see below)
      bridge()
        .setColumnWidths(type, { ...useColumns.getState().types[type]?.widths, ...next })
        .catch(() => {});
    }, saveWidthsAfter);
  };
  // a dragged width goes once the saved one is the same, not when the save returns: its push may come
  // after the reply, and in between the old saved width would show (the column flips back and forth)
  useEffect(() => {
    setDragged((d) => {
      const left = Object.entries(d).filter(([c, w]) => saved?.[c] !== w);
      return left.length === Object.keys(d).length ? d : Object.fromEntries(left);
    });
  }, [saved]);

  const d = data.current;
  // a resized column stops growing: it keeps the width it was dragged to
  const columns: GridColumn[] = d.columns.map((c) => {
    const title = columnTitle(c.name, titles);
    const w = widths[c.name];
    if (w !== undefined) return { title, id: c.name, width: w };
    return {
      title,
      id: c.name,
      grow: c.name === "NAME" ? 1 : undefined,
      // renamed, CHANGES still needs room for its bars
      width: title === c.name ? defaultWidth(c) : Math.max(c.changes ? defaultWidth(c) : 60, title.length * 8 + 28),
    };
  });
  drawn.current = columns.length;

  const getCellContent = ([col, row]: Item): GridCell => {
    const l = layout(rowAt(data.current, row), col, data.current.columns[col], nowOf(data.current));
    return { kind: GridCellKind.Text, data: l.text, displayData: l.text, allowOverlay: false, readonly: true };
  };

  // the sorted column's header: Glide draws it as usual, then a small triangle at its right edge
  const drawHeader: DrawHeaderCallback = (args, drawContent) => {
    // surface: metal: brushed metal under engraved titles
    if (look.surface === "metal") {
      const { ctx, rect } = args;
      const metal = colors["metal"]!;
      const g = ctx.createLinearGradient(0, rect.y, 0, rect.y + rect.height);
      g.addColorStop(0, toHex(colors["metal-fg"]!, 0.16, metal));
      g.addColorStop(0.5, metal);
      g.addColorStop(1, toHex(colors["bg"]!, 0.6, metal));
      ctx.save();
      ctx.fillStyle = g;
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      ctx.shadowColor = withAlpha(colors["bg"]!, 0.9);
      ctx.shadowOffsetY = -1;
      drawContent();
      ctx.restore();
    } else drawContent();
    if (!sort || args.column.id?.toUpperCase() !== sort.column.toUpperCase()) return;
    const { ctx, rect } = args;
    const s = 4;
    const x = rect.x + rect.width - 10;
    const y = rect.y + rect.height / 2;
    ctx.save();
    ctx.fillStyle = colors["fg"]!;
    ctx.beginPath();
    if (sort.desc) {
      ctx.moveTo(x - s, y - s / 2);
      ctx.lineTo(x + s, y - s / 2);
      ctx.lineTo(x, y + s / 2 + 1);
    } else {
      ctx.moveTo(x - s, y + s / 2);
      ctx.lineTo(x + s, y + s / 2);
      ctx.lineTo(x, y - s / 2 - 1);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  // the theme's glow (style glow) around what's drawn next, until the caller restores the context
  const glow = (ctx: CanvasRenderingContext2D, color: string, blur: number) => {
    if (look.glow <= 0) return;
    ctx.shadowColor = color;
    ctx.shadowBlur = blur * look.glow;
  };
  const selectedRow = d.total ? Math.min(selected, d.total - 1) : -1;

  const drawCell: DrawCellCallback = (args, drawContent) => {
    const { ctx, rect, col, row, theme: t } = args;
    const r = rowAt(data.current, row);
    const column = data.current.columns[col];
    const l = layout(r, col, column, nowOf(data.current), data.current.columns);
    // The background: marked for an action on many rows (under a diff tint), blended into one opaque color.
    // A repaint of single cells (updateCells: the ages' tick, a frame's changed rows) wipes only the
    // cell's inside, not its top pixel row and left one (the grid line), and redraws no grid lines: a
    // translucent fill there would add up with each repaint into a border growing ever stronger.
    // An opaque one paints the same on every repaint, and it spares the grid line's pixel.
    // Glide's fill (the selected row's accent), passed but missing from the callback's type
    let bg = blend((args as { cellFillColor?: string }).cellFillColor ?? t.bgCell, t.bgCell);
    if (r?.marked) bg = blend(withAlpha(colors["marked"]!, 0.28), bg);
    if (l.tint) bg = blend(withAlpha(colors[l.tint]!, 0.16), bg);
    ctx.fillStyle = bg;
    ctx.fillRect(rect.x + 1, rect.y, rect.width - 1, rect.height);
    // and a bar at a marked row's left edge
    if (r?.marked && col === 0) {
      ctx.fillStyle = colors["marked"]!;
      ctx.fillRect(rect.x, rect.y, 3, rect.height);
    }
    const textColor = colors[colorVar[l.color]]!;
    ctx.fillStyle = textColor;
    ctx.font = `${t.baseFontStyle} ${t.fontFamily}`;
    ctx.textBaseline = "middle";
    const pad = t.cellHorizontalPadding;
    const y = rect.y + rect.height / 2;
    const w = ctx.measureText(l.text).width;
    const x = l.align === "right" ? rect.x + rect.width - pad - w : rect.x + textInset(l, look, pad);
    const extra = decor(l, look);
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.width, rect.height);
    ctx.clip();
    // selection: edge: the accent at the selected row's left edge, over a mark's; its glow kept to the cell,
    // as the opaque background wipes only the cell on a repaint
    if (look.selection === "edge" && col === 0 && row === selectedRow) {
      ctx.save();
      glow(ctx, colors["accent"]!, 6);
      ctx.fillStyle = colors["accent"]!;
      ctx.fillRect(rect.x, rect.y, 3, rect.height);
      ctx.restore();
    }
    if (l.hiddenMarker) {
      ctx.fillStyle = colors["hidden"]!;
      ctx.fillRect(rect.x, rect.y + 3, 3, rect.height - 6);
      ctx.fillStyle = textColor;
    }
    const sel = useTextSel.getState()[serverId];
    const selectedText = sel && current(sel, r, data.current.columns) === col;
    const gauge = r && metricGauge(l.text, column, gauges);
    if (r && (gauge || column?.changes) && !selectedText) {
      // Grep still matches the numeric text: highlight the whole cell when it does.
      if (terms.length && rangesOf(r)[col]?.length) {
        ctx.save();
        ctx.globalAlpha = 0.45;
        ctx.fillStyle = colors["match"]!;
        ctx.fillRect(rect.x + pad - 2, rect.y + 3, Math.max(0, rect.width - 2 * pad + 4), rect.height - 6);
        ctx.restore();
      }
      if (gauge) drawGauge(ctx, rect, gauge, colors, pad, l.strike);
      else drawChanges(ctx, rect, l.text, r.activity, colors, textColor, pad, l.strike);
      ctx.restore();
      return;
    }
    // age and restarts cells show "5m" but grep matched the raw timestamp: offsets don't apply
    if (r && terms.length && !clockRendered(column)) {
      ctx.save();
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = colors["match"]!;
      for (const [s, e] of rangesOf(r)[col] ?? []) {
        const x0 = x + ctx.measureText(l.text.slice(0, s)).width;
        ctx.fillRect(x0, rect.y + 3, ctx.measureText(l.text.slice(s, e)).width, rect.height - 6);
      }
      ctx.restore();
    }
    // the cell's text selection, if it still holds (the text unchanged)
    if (selectedText) {
      const [s, e] = shownRange(sel, nowOf(data.current));
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = colors["accent"]!;
      const x0 = x + ctx.measureText(l.text.slice(0, s)).width;
      ctx.fillRect(x0, rect.y + 3, ctx.measureText(l.text.slice(s, e)).width, rect.height - 6);
      ctx.restore();
    }
    ctx.fillStyle = textColor;
    // panels: lcd: every text glows in its color
    if (look.panels === "lcd") {
      ctx.shadowColor = withAlpha(textColor, 0.6);
      ctx.shadowBlur = 6;
    }
    if (l.color === "bad") glow(ctx, textColor, 8);
    if (extra.marker) drawMarker(ctx, rect.x + pad + 3, y);
    // canvas text ignores CSS's font-variant-ligatures: off breaks them up (same widths, see unligate)
    ctx.fillText(ligatures ? l.text : unligate(l.text), x, y);
    if (l.strike) ctx.fillRect(x, y, w, 1);
    const bar = extra.bar && l.ready ? barBox(x + w, rect.x + rect.width, pad) : undefined;
    if (bar && l.ready) {
      if (l.strike) ctx.globalAlpha = 0.5;
      glow(ctx, textColor, 4);
      drawReadyBar(ctx, bar, y, l.ready, textColor, colors["border"]!);
    }
    ctx.restore();
    void drawContent;
  };

  const onVisible = (r: Rectangle) => {
    clearTooltip();
    const overscan = 30;
    const offset = Math.max(0, r.y - overscan);
    // pane may close while the request is in flight
    bridge().setViewport(serverId, offset, r.height + 2 * overscan).catch(() => {});
  };

  const selection: GridSelection = {
    columns: CompactSelection.empty(),
    rows: d.total ? CompactSelection.fromSingleSelection(Math.min(selected, d.total - 1)) : CompactSelection.empty(),
  };

  return (
    <div ref={grid} className="kw-grid contents" onMouseDown={onMouseDown} onMouseLeave={leaveTooltip}>
    <DataEditor
      ref={ref}
      width="100%"
      height="100%"
      columns={columns}
      rows={d.total}
      rowHeight={heights.row}
      headerHeight={heights.header}
      getCellContent={getCellContent}
      drawCell={drawCell}
      drawHeader={drawHeader}
      // a click sorts by the column; Glide sends none for the resize edge or a drag to another column
      onHeaderClicked={(col) => {
        const name = d.columns[col]?.name;
        if (name) onSort?.(name);
      }}
      theme={theme}
      onVisibleRegionChanged={onVisible}
      onItemHovered={onItemHovered}
      // drag a header to move the column (it's saved for the type, as the column dialog does);
      // drag a header edge to resize, double-click it to fit the visible cells
      onColumnMoved={onColumnMoved && ((from, to) => {
        if (from === to) return;
        const cols = data.current.columns;
        const order = cols.map((c) => c.name);
        const [moved] = order.splice(from, 1);
        order.splice(to, 0, moved!);
        // shown at once, not when Go's frame with the saved order comes (back if nothing was saved)
        const { undo } = paneData.moveColumns(serverId, columnMove(cols.length, from, to));
        const saved = (ok: boolean) => void (ok || undo());
        // the MATCH column isn't one of the resource's: its place is the column it follows, saved for the type
        const fc = cols.findIndex((c) => c.find);
        if (from === fc) {
          if (!type) return undo();
          return void bridge().setTypeMatch(type, to > 0 ? order[to - 1]! : "").then(() => true, () => false).then(saved);
        }
        // another column: moved among the resource's columns (and CHANGES), MATCH left out
        const others = fc < 0 ? order : order.filter((n) => n !== cols[fc]!.name);
        void onColumnMoved(fc >= 0 && from > fc ? from - 1 : from, others.indexOf(moved!)).then(saved);
      })}
      onColumnResize={(c, _, __, withGrow) => onColumnResize(c.id!, withGrow)}
      minColumnWidth={40}
      maxColumnWidth={2000}
      smoothScrollX
      smoothScrollY
      rowSelect="single"
      // rows only: a header click or a moved column selects no column (resizing would then size all selected ones)
      columnSelect="none"
      rowMarkers="none"
      gridSelection={selection}
      onGridSelectionChange={(s) => {
        if (dragging.current) return;
        if (marking.current) return void (marking.current = false);
        const r = s.current?.cell[1] ?? s.rows.first();
        if (r !== undefined) onSelect(r);
      }}
      // no onCellActivated: a double-click selects a word (onMouseDown), ⏎ / y open the YAML
      onHeaderContextMenu={(_, e) => {
        e.preventDefault(); // no webview context menu
        onHeaderMenu?.();
      }}
      onCellContextMenu={([col, row], e) => {
        e.preventDefault(); // no webview context menu
        onContextMenu?.(row, e.bounds.x + e.localEventX, e.bounds.y + e.localEventY, d.columns[col]?.name);
      }}
      keybindings={{ search: false, selectAll: false, copy: true, downFill: false, rightFill: false, clear: false }}
      getCellsForSelection
    />
    <CellTooltip ref={tooltip} onPin={pin} />
    <PinnedCards ref={pins} anchor={pinAnchor} covered={covered} />
    </div>
  );
}
