import { useEffect } from "react";
import { useKubeconfigTrust } from "../transport/trust";
import { useGCloudLogin } from "../transport/gcloud";
import { dispatch, logMoment, openLaunch } from "../commands";
import { useConfig } from "../store/config";
import { bridge, paneData, useUI } from "../store/store";
import { tooltipKeys } from "../grid/tooltipKeys";
import * as S from "../store/state";
import { chord, commandIds, editorModal, editorMoves, fieldReserved, keyContexts, resolveIn, suppressedDefaults, type CommandId } from "./keymap";

/** The focused pane shows the past (its frames say so), or a change log's table does. */
function traveling(s: S.UIState): boolean {
  const pane = S.focusedPane(s);
  if (pane.changeLog) return !!logMoment(pane);
  const id = pane.serverId;
  return !!id && !!paneData.get(id).status?.at;
}

/**
 * Owns all shortcuts: resolves keydown via the keymap and suppresses webview
 * defaults. Native menu items (keys/appMenu.ts) arrive here too, as command ids.
 */
export function useKeys() {
  useEffect(() => {
    const suppressed = new Set(suppressedDefaults);
    const onKey = (e: KeyboardEvent) => {
      if (useKubeconfigTrust.getState().requests.length || useGCloudLogin.getState().request) return;
      const c = chord(e);
      // a pinned hover card takes its own keys: Esc closes it, ⌘C copies its selection
      if (e.target instanceof Element && e.target.closest("[data-pinned-card]") && (fieldReserved(c) || c === "Meta+C")) return;
      // A focused status entry uses the button's native activation, not the
      // table's Enter (open object) or Space (mark row).
      if ((c === "Enter" || c === "Space") && e.target instanceof Element && e.target.closest("button[data-error-anchor]")) return;
      const tip = tooltipKeys.current;
      if (tip) {
        if (c === "Escape" || ((c === "Meta+C" || c === "Ctrl+C") && tip.interacting())) {
          if (c === "Escape") tip.dismiss();
          else tip.copy();
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        // Selection and the copy button use browser keys while the card has focus.
        if (e.target instanceof Element && e.target.closest("[data-hover-card]") && fieldReserved(c)) return;
        if (!["Meta", "Control", "Shift", "Alt"].includes(e.key)) tip.dismiss();
      }
      // a click on a dialog's padding (focus on the body) or beside a modal dialog (focus on the
      // table behind it) leaves its fields, out of reach of the dialog's own Esc: hand Esc to the
      // topmost open dialog, which closes the way it always does (not a pinned card: it stays until
      // closed from within, and may be hidden in another tab)
      const outside = !(e.target instanceof Element && e.target.closest('[role="dialog"]'));
      if (c === "Escape" && outside && (e.target === document.body || e.target === document.documentElement || useUI.getState().focus === "dialog")) {
        const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]:not([data-pinned-card])');
        const top = dialogs[dialogs.length - 1];
        if (top) {
          e.preventDefault();
          e.stopPropagation();
          top.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
          return;
        }
      }
      // an open Monaco find widget closes on Esc before the detail view does
      if (c === "Escape" && e.target instanceof Element && e.target.closest(".find-widget.visible")) return;
      // so does a field's open suggestion list (the filter bar's label and CEL fields) before the field
      if (c === "Escape" && e.target instanceof Element && e.target.getAttribute("aria-expanded") === "true") return;
      // a filter bar field takes its own Esc: it puts the previous value back before leaving
      if (c === "Escape" && e.target instanceof Element && e.target.hasAttribute("data-revert")) return;
      // typing in Monaco's find field is text, not the detail view's d/j/k/y … keys
      if (e.target instanceof Element && e.target.closest(".find-widget") && fieldReserved(c)) return;
      // so is its right-click menu: ⏎ runs the entry, Esc closes the menu (not the detail view)
      // (it may live in a shadow root: the path, not the target, has it)
      if (fieldReserved(c) && e.composedPath().some((n) => n instanceof Element && n.classList.contains("monaco-menu"))) return;
      // ⌘F in the detail view opens Monaco's find (suppressedDefaults would block it)
      if (c === "Meta+F" && e.target instanceof Element && e.target.closest(".monaco-editor")) return;
      const s = useUI.getState();
      // the YAML editor in a dialog (the node shell's) is modal too, without keys of its own but wrap's: Esc is the dialog's
      const dialogEditor = s.focus === "dialog" && e.target instanceof Element && e.target.closest("[data-editor]");
      const wrapKey = resolveIn(c, ["edit"], useConfig.getState().bindings) === "detail.toggleWrap";
      const cmd = dialogEditor ? (wrapKey ? "detail.toggleWrap" : undefined) : resolveIn(c, keyContexts(s.focus, traveling(s)), useConfig.getState().bindings);
      if (cmd) {
        e.preventDefault();
        e.stopPropagation();
        // a held key (Esc climbing decoded levels) stops short of leaving or closing an object view
        dispatch(cmd, { repeat: e.repeat });
        return;
      }
      if (suppressed.has(c)) e.preventDefault();
    };
    // the ⌃⇥ switcher commits when ⌃ is released, and must not outlive a lost window focus
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Control" && useUI.getState().switcher) dispatch("tab.switcherCommit");
    };
    const onBlur = () => {
      if (useUI.getState().switcher) dispatch("tab.switcherCancel");
    };
    const known = new Set<string>(commandIds);
    // a ⌘ chord an editor leaves to Monaco but Monaco doesn't use (⌘T, ⌘1 …) would fire as the native
    // menu's key equivalent: menu commands wait until the editor is closed or left
    const editing = () => editorModal(useUI.getState().focus) || !!document.activeElement?.closest("[data-editor]");
    const offMenu = bridge().onCommand((c) => {
      if (useKubeconfigTrust.getState().requests.length || useGCloudLogin.getState().request) return;
      if (c === "table.copy" && tooltipKeys.current?.interacting()) return tooltipKeys.current.copy();
      tooltipKeys.current?.dismiss();
      // the menu's Toggle Line Wrap applies to the editor too
      if (known.has(c) && (!editing() || editorMoves(c as CommandId) || c === "detail.toggleWrap")) dispatch(c as CommandId);
    });
    const offLaunch = bridge().onLaunch(openLaunch);
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("keyup", onKeyUp, { capture: true });
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("keyup", onKeyUp, { capture: true });
      window.removeEventListener("blur", onBlur);
      offMenu();
      offLaunch();
    };
  }, []);
}
