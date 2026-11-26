import type { ITheme } from "ghostty-web";
import { toHex } from "../grid/cells";

export function terminalTheme(readonly = false): ITheme {
  const color = (name: string) => toHex(getComputedStyle(document.documentElement).getPropertyValue("--color-" + name).trim());
  return {
    background: color("bg"), foreground: color("fg"), cursor: color(readonly ? "bg" : "accent"),
    cursorAccent: color("bg"), selectionBackground: color("bg-hover"),
    black: color("bg"), red: color("deleted"), green: color("added"), yellow: color("changed"),
    blue: color("accent"), magenta: color("hidden"), cyan: color("match"), white: color("fg"),
    brightBlack: color("fg-muted"), brightRed: color("deleted"), brightGreen: color("added"), brightYellow: color("changed"),
    brightBlue: color("accent"), brightMagenta: color("hidden"), brightCyan: color("match"), brightWhite: color("fg"),
  };
}
