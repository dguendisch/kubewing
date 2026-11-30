import { create } from "zustand";
import type { TabsPosition } from "../transport/types";
import { useConfig } from "./config";

/** The tab side bar's width (tabs.position: left): as last dragged (history.yaml), else the default. Bounds as Go's. */
export const SIDE_WIDTH = { default: 220, min: 120, max: 600 } as const;

export const useSideWidth = create<{ width: number }>(() => ({ width: SIDE_WIDTH.default }));

/** A width the side bar can have in a window this wide: the panes keep some room. */
export const clampSideWidth = (w: number, windowWidth = window.innerWidth) =>
  Math.round(Math.max(SIDE_WIDTH.min, Math.min(w, SIDE_WIDTH.max, Math.max(SIDE_WIDTH.min, windowWidth - 240))));

const position = (p: TabsPosition | undefined): TabsPosition => (p === "left" ? "left" : "top");

/** Where the tab bar is (config.yaml tabs.position). */
export const useTabsPosition = () => useConfig((c) => position(c.config?.config.tabs?.position));
export const tabsPosition = () => position(useConfig.getState().config?.config.tabs?.position);

/** The top bar's first row (tabs and groups) and its second one (a group's tabs). */
export const TAB_BAR = 29;
export const GROUP_ROW = 27;
/** The side bar's strip above the tabs, where the window's traffic lights are. */
export const SIDE_TOP = 28;

/**
 * What a window adds around a tab's panes for its tab bar: the top bar's
 * rows above (groupRow: a group's tabs, a second row), or the side bar beside.
 */
export function barInsets(groupRow = false): { x: number; y: number } {
  return tabsPosition() === "left" ? { x: useSideWidth.getState().width, y: 0 } : { x: 0, y: TAB_BAR + (groupRow ? GROUP_ROW : 0) };
}
