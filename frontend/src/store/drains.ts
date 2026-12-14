import { create } from "zustand";

/** A drain started from a pane: its output so far and, once it ended, its exit. */
export interface Drain {
  session: string;
  pane: string;
  /** resource/name, as the status line names it. */
  what: string;
  /** The kubeconfig context it runs on: with what, which node it drains. */
  context: string;
  lines: string[];
  /** Output after the last newline. */
  partial: string;
  /** "0", or why it failed. */
  exit?: string;
  /** Stopped from its dialog: its "0" isn't a success. */
  stopped?: boolean;
  /** Stops listening to its session (set while it runs). */
  detach?: () => void;
}

/** Drains by session, from their start until they ended and were reported (or their dialog closed). */
export const useDrains = create<Record<string, Drain>>(() => ({}));
