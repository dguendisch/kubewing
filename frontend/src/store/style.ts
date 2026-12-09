import { fontStack } from "./font";

/**
 * Theme tokens that aren't colors: how the UI is drawn beyond its palette
 * (Go's styleTokens validates their values; the lint keeps both lists
 * equal). Unset, everything looks as without a theme.
 */
export const styleTokens = ["font-label", "label-case", "label-tracking", "corners", "frame", "glow", "backdrop", "scanlines", "ready", "state-marker", "selection", "surface", "panels", "dim"] as const;
export type StyleToken = (typeof styleTokens)[number];

export interface Style {
  /** Labels' font family (tabs, chips, headings, column headers); undefined: the UI font. */
  labelFont?: string;
  labelCase: "none" | "upper";
  /** Labels' letter spacing (CSS length). */
  labelTracking: string;
  /** Square: no rounding; chamfer: no rounding, tabs and chips with cut corners. */
  corners: "round" | "square" | "chamfer";
  /** Brackets: corner brackets on the focused pane and on accented menus and dialogs, a tinted pane header, an underlined tab. */
  frame: "plain" | "brackets";
  /** 0 … 1: how strongly frames, chips, the active tab, failed states and the cursor glow. */
  glow: number;
  /** Grid: faint grid lines over the window. */
  backdrop: "none" | "grid";
  /** Scanlines and a vignette over the window. */
  scanlines: boolean;
  /** Bar: READY's "n/m" with a bar of its containers. */
  ready: "text" | "bar";
  /** Diamond: a marker in the state's color before a state cell. */
  stateMarker: "none" | "diamond";
  /** Edge: an accent bar at the selected row's (and menu entry's) left edge, besides the fill. */
  selection: "fill" | "edge";
  /** Metal: brushed metal (the metal tokens) on the window, tab bar, pane strips and menu heads; bevelled tabs and buttons; panes as framed modules. Raised: panes as rounded cards off a darker window, their content inset. */
  surface: "flat" | "metal" | "raised";
  /** Lcd: tables, YAML, shells, logs and fields on inset, glowing displays. */
  panels: "flat" | "lcd";
  /** The window dims behind an open dialog (not menus or hover cards). */
  dim: boolean;
}

export const defaultStyle: Style = {
  labelCase: "none",
  labelTracking: "0",
  corners: "round",
  frame: "plain",
  glow: 0,
  backdrop: "none",
  scanlines: false,
  ready: "text",
  stateMarker: "none",
  selection: "fill",
  surface: "flat",
  panels: "flat",
  dim: false,
};

/** A theme's style tokens over the defaults (Go validated the values). Pure. */
export function resolveStyle(theme: Partial<Record<string, string>>): Style {
  const pick = <K extends keyof Style>(token: StyleToken, key: K): Style[K] => (theme[token] ?? defaultStyle[key]) as Style[K];
  return {
    labelFont: theme["font-label"],
    labelCase: pick("label-case", "labelCase"),
    labelTracking: pick("label-tracking", "labelTracking"),
    corners: pick("corners", "corners"),
    frame: pick("frame", "frame"),
    glow: theme.glow ? Number(theme.glow) : 0,
    backdrop: pick("backdrop", "backdrop"),
    scanlines: theme.scanlines === "true",
    ready: pick("ready", "ready"),
    stateMarker: pick("state-marker", "stateMarker"),
    selection: pick("selection", "selection"),
    surface: pick("surface", "surface"),
    panels: pick("panels", "panels"),
    dim: theme.dim === "true",
  };
}

/**
 * A style on the document root: CSS variables and data-kw-* attributes,
 * which theme.css styles; undefined removes one (the default look). Pure.
 */
export function styleDom(s: Style): { vars: Record<string, string | undefined>; attrs: Record<string, string | undefined> } {
  return {
    vars: {
      "--font-label": s.labelFont ? fontStack(s.labelFont, "var(--font-mono)") : undefined,
      "--kw-label-case": s.labelCase === "upper" ? "uppercase" : undefined,
      // beside uppercase chips: lowercase texts up by half of cap height less x-height, each in its own font (theme.css .kw-text-lift)
      "--kw-text-lift": s.labelCase === "upper" ? "calc((1ex - 1cap) / 2)" : undefined,
      "--kw-label-tracking": s.labelTracking === "0" ? undefined : s.labelTracking,
      "--kw-glow": s.glow > 0 ? String(s.glow) : undefined,
    },
    attrs: {
      "data-kw-corners": s.corners === "round" ? undefined : s.corners,
      "data-kw-frame": s.frame === "brackets" ? "brackets" : undefined,
      "data-kw-glow": s.glow > 0 ? "" : undefined,
      "data-kw-backdrop": s.backdrop === "grid" ? "grid" : undefined,
      "data-kw-scanlines": s.scanlines ? "" : undefined,
      "data-kw-selection": s.selection === "edge" ? "edge" : undefined,
      "data-kw-surface": s.surface === "metal" ? "metal" : undefined,
      "data-kw-raised": s.surface === "raised" ? "" : undefined,
      "data-kw-panels": s.panels === "lcd" ? "lcd" : undefined,
      "data-kw-dim": s.dim ? "" : undefined,
    },
  };
}

let applied = defaultStyle;

/** The style in effect, for the canvas grid (re-read on themeGen). */
export function style(): Style {
  return applied;
}

export function applyStyle(s: Style) {
  applied = s;
  const root = document.documentElement;
  const { vars, attrs } = styleDom(s);
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) root.style.removeProperty(k);
    else root.style.setProperty(k, v);
  }
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined) root.removeAttribute(k);
    else root.setAttribute(k, v);
  }
}
