import { useEffect, useState } from "react";
import { submitDebug } from "../commands";
import { Combobox } from "../complete/Combobox";
import { useConfig } from "../store/config";
import { bridge, setUI, useUI } from "../store/store";
import * as S from "../store/state";
import { debugVolumes, type Batch, type ContainerInfo, type DebugOptions, type DebugProfile } from "../transport/types";
import { checkDebug, checkDebugMany, commonTargets, defaultVolumes, imageSuggestions, initialDebug, profileCandidates, profileHints, targetCandidates, volumesHint } from "./debugForm";

/**
 * b: a debug container (kubectl debug) in the selected pod. Asks for the
 * image (prefilled from config.yaml's debug.image, else the last one that
 * started; the last 10 are offered, from history.yaml, ✕ forgets one), the container whose
 * processes it shares (the pod's default; empty = none), the security
 * profile, all completion fields like ⌘O's, and which of the pod's volumes
 * it mounts: radios, each with what it does (config.yaml's debug.volumes,
 * else mirrored: the target's). The debug is already prepared
 * (the safety policy said yes); a confirmation, if the rule asks for one,
 * comes after. ⏎ on a highlighted suggestion takes it, ⏎ otherwise starts
 * (from any field); Esc cancels.
 */
export function DebugDialog() {
  const o = useUI((s) => (s.overlay?.kind === "debug" ? s.overlay : undefined));
  const serverId = useUI((s) => (s.overlay?.kind === "debug" ? s.panes[s.overlay.pane]?.serverId : undefined));
  if (o?.batch) return <Dialog key={o.batch.pending[0]!.token} batch={o.batch} />;
  if (!o?.pending || !o.key || !serverId) return null;
  return <Dialog key={o.pending.token} serverId={serverId} rowKey={o.key} pod={o.pending.action.name} />;
}

/**
 * One pod (serverId, rowKey, pod), or the marked pods (batch): then the
 * target is a container every pod has, empty for each pod's own default,
 * and a debug container starts in each, a pane each in a tab of their own.
 */
function Dialog({ serverId, rowKey, pod, batch }: { serverId?: string; rowKey?: string; pod?: string; batch?: Batch }) {
  const cfg = useConfig((s) => s.config?.config.debug);
  const [containers, setContainers] = useState<ContainerInfo[]>();
  const [recent, setRecent] = useState<string[]>([]);
  // many pods: no target typed is each pod's default, whose mounts mirrored takes
  const [opts, setOpts] = useState<DebugOptions>(() => (batch ? { ...initialDebug(cfg, []), target: "", volumes: defaultVolumes(cfg) } : initialDebug(cfg, [])));
  const [error, setError] = useState<string>();
  const pods = batch?.rows.map((r) => r.containers ?? []);

  useEffect(() => {
    bridge()
      .debugImages()
      .then((r) => {
        setRecent(r);
        // nothing configured and nothing typed yet: the last image that started
        setOpts((x) => (x.image ? x : { ...x, image: initialDebug(cfg, [], r).image }));
      }, () => {});
  }, []);

  useEffect(() => {
    if (!serverId || !rowKey) return;
    bridge()
      .rowInfo(serverId, rowKey)
      .then(
        (r) => {
          const cs = r.containerInfo ?? [];
          setContainers(cs);
          // a target to mirror the mounts of: the configured volumes, unless changed meanwhile
          setOpts((x) => {
            if (x.target) return x;
            const i = initialDebug(cfg, cs);
            return { ...x, target: i.target, volumes: x.volumes === initialDebug(cfg, []).volumes ? i.volumes : x.volumes };
          });
        },
        () => setContainers([]),
      );
  }, [serverId, rowKey]);

  const set = (k: keyof DebugOptions) => (v: string) => {
    setError(undefined);
    setOpts((x) => ({ ...x, [k]: v }));
  };
  // ⏎ in a field passes its final value (an accepted suggestion) along
  const submit = (o: DebugOptions) => {
    const r = pods ? checkDebugMany(o, pods) : checkDebug(o, containers ?? []);
    if ("error" in r) return setError(r.error);
    void submitDebug(r.opts).then((err) => err && setError(err));
  };
  const field = "rounded border border-border bg-bg px-2 py-1 text-fg outline-none focus:border-accent";

  return (
    <form
      role="dialog"
      aria-label={batch ? "debug containers" : "debug container"}
      className="absolute top-16 left-1/2 z-30 flex w-[30rem] -translate-x-1/2 flex-col gap-2 border border-accent bg-bg-elev p-3 shadow-dialog"
      onSubmit={(e) => {
        e.preventDefault();
        submit(opts);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") setUI(S.closeOverlay);
      }}
    >
      <div className="text-fg">
        {batch ? (
          <>
            debug containers in <span className="font-semibold">{batch.rows.length} pods</span>
            <span className="text-fg-muted"> · a pane each, in a new tab</span>
          </>
        ) : (
          <>
            debug container in <span className="font-semibold">{pod}</span>
          </>
        )}
      </div>
      {batch ? <div className="truncate text-fg-muted">{batch.rows.map((r) => r.name).join(", ")}</div> : null}
      {batch?.skipped?.length ? <div className="text-fg-muted">skipped (not pods): {batch.skipped.join(", ")}</div> : null}
      <label className="flex flex-col gap-1 text-fg-muted">
        image
        {/* suggestions (configured image, history) open on typing or ↓, not on focus */}
        <Combobox
          label="image"
          autoFocus
          value={opts.image}
          onChange={set("image")}
          enterAccepts
          onSubmit={(image) => submit({ ...opts, image })}
          // history entries can be forgotten (✕); the configured image belongs to config.yaml
          candidates={imageSuggestions(cfg, recent).map((i) => ({ value: i, label: i, detail: i === cfg?.image ? "config.yaml" : undefined, removable: i !== cfg?.image }))}
          onRemove={(c) => void bridge().removeDebugImage(c.value).then(setRecent, () => {})}
          placeholder="e.g. busybox, nicolaka/netshoot"
          className={`w-full ${field} ${error ? "border-deleted" : ""}`}
        />
      </label>
      <div className="flex gap-2">
        <label className="flex flex-1 flex-col gap-1 text-fg-muted">
          target (shares its processes)
          <Combobox
            label="target"
            value={opts.target}
            onChange={set("target")}
            enterAccepts
            onSubmit={(target) => submit({ ...opts, target })}
            candidates={pods ? commonTargets(pods) : targetCandidates(containers ?? [])}
            placeholder={pods ? "each pod's default" : "none"}
            className={`w-full ${field}`}
          />
        </label>
        <label className="flex flex-1 flex-col gap-1 text-fg-muted">
          profile
          <Combobox
            label="profile"
            value={opts.profile}
            onChange={set("profile")}
            enterAccepts
            onSubmit={(profile) => submit({ ...opts, profile })}
            candidates={profileCandidates}
            placeholder="general"
            className={`w-full ${field}`}
          />
        </label>
      </div>
      <div className="text-small text-fg-muted">{profileHints[(opts.profile.trim() || "general") as DebugProfile] ?? "\u00a0"}</div>
      <div role="radiogroup" aria-label="mount volumes" className="flex flex-col gap-1">
        <span className="text-fg-muted">mount volumes</span>
        {debugVolumes.map((v) => (
          <label key={v} className="flex items-baseline gap-1.5 text-fg">
            <input
              type="radio"
              name="debug-volumes"
              aria-label={v}
              checked={opts.volumes === v}
              onChange={() => set("volumes")(v)}
              // ⏎ starts, as from the other fields
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                submit(opts);
              }}
              className="accent-accent"
            />
            <span className="w-20 shrink-0">{v}</span>
            {/* one pod: an empty target is none */}
            <span className="text-small text-fg-muted">{volumesHint(v, pods ? opts.target : opts.target.trim() || "-")}</span>
          </label>
        ))}
      </div>
      {error ? (
        <div role="alert" className="text-deleted">
          {error}
        </div>
      ) : null}
      <div className="text-fg-muted">⏎ start · esc cancel</div>
    </form>
  );
}
