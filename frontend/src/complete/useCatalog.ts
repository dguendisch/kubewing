import { useEffect, useState } from "react";
import { bridge } from "../store/store";
import type { Catalog } from "../transport/types";

/** Catalog plus whether a backend reply has arrived yet (before that, nothing about it is known). */
export type CatalogState = Catalog & { ready: boolean };

const empty = (context: string): CatalogState => ({ context, resources: [], namespaces: [], loading: false, gen: 0, ready: false });

/** Poll interval while the backend is still fetching. */
const LOADING_POLL_MS = 250;
/** Poll interval while a list failed (e.g. offline): the backend retries, an open dialog picks it up. */
const ERROR_POLL_MS = 2000;

/**
 * Completion data for a context while `active` (e.g. the dialog is open).
 * The backend fills it in asynchronously; this polls only while it loads
 * or a list failed (the backend retries those, e.g. once the network is back).
 * With wait it also polls until the backend tracks the context: a pane is opening on it.
 * The catalog is sent whole: a few hundred types, filtered client-side.
 */
export function useCatalog(context: string, active: boolean, wait = false): CatalogState {
  const [cat, setCat] = useState<CatalogState>(() => empty(context));
  useEffect(() => {
    if (!active) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      bridge()
        .catalog(context)
        .then(
          (c) => {
            if (stop) return;
            // lists Go sent as null (none yet) are empty ones
            // the same lists stay as they are (progress moves on without a new gen)
            setCat((prev) => (prev.context === c.context && prev.gen === c.gen && c.gen !== 0 ? (c.loading ? { ...prev, progress: c.progress } : prev) : { ...c, resources: c.resources ?? [], namespaces: c.namespaces ?? [], ready: true }));
            if (c.loading || (wait && c.gen === 0)) timer = setTimeout(load, LOADING_POLL_MS);
            else if (c.errors && Object.keys(c.errors).length > 0) timer = setTimeout(load, ERROR_POLL_MS);
          },
          () => {
            if (stop) return;
            setCat({ ...empty(context), ready: true });
            timer = setTimeout(load, ERROR_POLL_MS);
          },
        );
    setCat((prev) => (prev.context === context ? prev : empty(context)));
    load();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [context, active, wait]);
  return cat;
}
