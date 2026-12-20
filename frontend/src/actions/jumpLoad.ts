import { bridge, useUI } from "../store/store";
import { jumpItems, useJump } from "./jump";

type Select = (items: ReturnType<typeof jumpItems>, keepId?: string) => void;

/**
 * Loads the jump menu's entries for a row into useJump: the relations (from
 * an object's YAML the field at the cursor's references first, or a blame
 * line's managers), then the owner chain, filled in when checked. The owned
 * scan and the Observability Links run on request (useJump's scan and
 * toggleLinks). Shared by ⌘J and the palette's jump to… stage; select is
 * told the entries each time they change (the entry to keep highlighted, if
 * any). Returns the cleanup: later answers are dropped, the entries cleared.
 */
export function loadJump(serverId: string, rowKey: string, opts: { field?: { text: string; line: number }; managers?: string[]; blame?: boolean }, select: Select, onError: (message: string) => void): () => void {
  const { field, managers, blame } = opts;
  const setError = onError;
  useJump.setState({ items: [], rel: undefined }, true);
  let live = true;
  // the field section (looked up from the YAML at the cursor) and the relations come together: the highlight starts once
  const fieldRels = field
    ? bridge()
        .fieldRelations(serverId, field.text, field.line)
        .catch((e: unknown) => [{ id: "field:error", section: "field" as const, label: "references at the cursor", gone: String((e as Error)?.message ?? e) }])
    : Promise.resolve(undefined);
  const lineManagers = blame && field
    ? bridge().blame(serverId, rowKey, field.text).then((r) => [...new Set(r.lines.find((l) => l.line === field.line)?.owners.map((o) => o.manager) ?? [])]).catch(() => [])
    : Promise.resolve(undefined);
  const lookup = managers ? bridge().managerRelations(serverId, rowKey, managers) : bridge().relations(serverId, rowKey);
  // the owner chain (a lookup per owner, one level after the other) starts alongside and is filled in when done
  const owners = managers
    ? undefined
    : bridge()
        .relationOwners(serverId, rowKey)
        .then(
          (o) => ({ owners: o }),
          (e: unknown) => ({ ownersError: String((e as Error)?.message ?? e) }),
        );
  Promise.all([lookup, fieldRels, lineManagers])
    .then(
      ([r, f, m]) => {
        if (!live) return;
        const scan = () => runScan(serverId, rowKey, select);
        const toggleLinks = () => runToggleLinks(serverId, rowKey, select);
        const next = jumpItems(r, { field: f, managers: m });
        useJump.setState({ rel: r, field: f, managers: m, items: next, scan, toggleLinks }, true);
        select(next);
        if (!r.ownersPending || !owners) return;
        void owners.then((patch) => {
          if (!live || useJump.getState().rel !== r) return;
          const cur = { ...useJump.getState(), ...patch };
          const at = cur.items[useUI.getState().overlay?.index ?? -1]?.id;
          const items = jumpItems(r, cur);
          useJump.setState({ ...patch, items });
          select(items, at);
        });
      },
      (e) => live && setError(String((e as Error)?.message ?? e)),
    );
  return () => {
    live = false;
    useJump.setState({ items: [], rel: undefined }, true);
  };
}

/**
 * Observability Links: ⏎ opens its links below it (looked up the first
 * time, the highlight on the first) and closes them again; an error stays
 * on the entry, ⏎ tries again.
 */
function runToggleLinks(serverId: string, rowKey: string, select: Select) {
  const st = useJump.getState();
  if (!st.rel || st.linksLoading) return;
  const update = (patch: Partial<typeof st>) => {
    const cur = { ...useJump.getState(), ...patch };
    const items = jumpItems(cur.rel!, cur);
    useJump.setState({ ...patch, items });
    return items;
  };
  const opened = (items: ReturnType<typeof jumpItems>) => select(items, items.find((i) => i.url)?.id ?? "links");
  if (st.linksOpen) return void select(update({ linksOpen: false }), "links");
  if (st.links) return void opened(update({ linksOpen: true }));
  select(update({ linksLoading: true, linksError: undefined }), "links");
  bridge()
    .observabilityLinks(serverId, rowKey)
    .then(
      (links) => {
        if (useJump.getState().rel !== st.rel) return; // menu closed or moved on
        opened(update({ linksLoading: false, linksOpen: true, links }));
      },
      (e) => {
        if (useJump.getState().rel !== st.rel) return;
        select(update({ linksLoading: false, linksError: String((e as Error)?.message ?? e) }), "links");
      },
    );
}

/**
 * The owned scan. For a cluster-scoped owner it lists every type in every
 * namespace, so the first ⏎ only asks (the entry says so) and the second runs it.
 */
function runScan(serverId: string, rowKey: string, select: Select) {
  const st = useJump.getState();
  if (!st.rel || st.scanning || st.scanned) return;
  const update = (patch: Partial<typeof st>) => {
    const cur = { ...useJump.getState(), ...patch };
    const items = jumpItems(cur.rel!, cur);
    useJump.setState({ ...patch, items });
    return items;
  };
  if (st.rel.scanAll && !st.scanAsked) return void select(update({ scanAsked: true }), "scan");
  select(update({ scanning: true, scanError: undefined }), "scan");
  bridge()
    .ownedScan(serverId, rowKey)
    .then(
      (r) => {
        if (useJump.getState().rel !== st.rel) return; // menu closed or moved on
        select(update({ scanning: false, scanned: r }));
      },
      (e) => {
        if (useJump.getState().rel !== st.rel) return;
        select(update({ scanning: false, scanError: String((e as Error)?.message ?? e) }), "scan");
      },
    );
}
