import type { Candidate } from "../complete/complete";
import { debugProfiles, debugVolumes, type ContainerInfo, type DebugConfig, type DebugOptions, type DebugProfile, type DebugVolumes } from "../transport/types";

/** The image field's suggestions: the configured default, then recent ones (Go's history.yaml). */
export function imageSuggestions(cfg: DebugConfig | undefined, recent: string[]): string[] {
  return [...new Set([...(cfg?.image ? [cfg.image] : []), ...recent])];
}

/** What each profile does to the debug container (kubectl debug --profile). */
export const profileHints: Record<DebugProfile, string> = {
  general: "SYS_PTRACE: strace, gdb on the target's processes",
  baseline: "no extra privileges",
  restricted: "non-root, all capabilities dropped",
  netadmin: "NET_ADMIN + NET_RAW: tcpdump, iptables",
  sysadmin: "privileged",
};

/** Containers a debug container can target: not ephemeral ones (as kubectl). An empty field = none. */
export function targetCandidates(cs: ContainerInfo[]): Candidate[] {
  return cs
    .filter((c) => c.kind !== "ephemeral")
    .map((c) => ({
      value: c.name,
      label: c.name,
      detail: [c.kind === "container" ? "" : c.kind, c.reason ?? c.state ?? "", c.default ? "default" : ""].filter(Boolean).join(" · ") || undefined,
    }));
}

export const profileCandidates: Candidate[] = debugProfiles.map((p) => ({ value: p, label: p, detail: profileHints[p] }));

/** Which of the pod's volumes each choice mounts. */
export const volumesHints: Record<DebugVolumes, string> = {
  mirrored: "the target's mounts, at its paths",
  organized: "every pod volume, under /volumes/<name>",
  none: "no volumes (as kubectl debug)",
};

/** What a volumes choice mounts, naming the target if there is one ("" = each pod's default, "-" = none). */
export function volumesHint(volumes: string, target: string): string {
  const v = volumes.trim() || "none", t = target.trim();
  if (v !== "mirrored") return volumesHints[v as DebugVolumes] ?? "";
  if (t === "-") return "the target's mounts, at their paths (needs a target)";
  return `${t ? `${t}'s` : "the target's"} mounts, at their paths`;
}

/** The confirmation's details of a debug container: image, profile, target, volumes. */
export function debugSummary(o: DebugOptions): string {
  const target = o.target && o.target !== "-" ? `, target ${o.target}` : "";
  const volumes = o.volumes && o.volumes !== "none" ? `, volumes ${o.volumes}` : "";
  return `image ${o.image}, profile ${o.profile || "general"}${target}${volumes}`;
}

/** The volumes value, or what's wrong with it; mirrored needs a target. */
function checkVolumes(volumes: string, hasTarget: boolean, none: string): { volumes: string } | { error: string } {
  const v = volumes.trim() || "none";
  if (!(debugVolumes as readonly string[]).includes(v)) return { error: `unknown volumes "${v}" (${debugVolumes.join(", ")})` };
  if (v === "mirrored" && !hasTarget) return { error: `volumes mirrored needs a target (${none}: organized or none)` };
  return { volumes: v };
}

/**
 * The dialog's values as Go takes them, or what's wrong with them. Target
 * and profile are free text (completion fields) but must name one of the
 * choices; an empty target means none (no shared processes). Pure.
 */
export function checkDebug(o: DebugOptions, cs: ContainerInfo[]): { opts: DebugOptions } | { error: string } {
  const image = o.image.trim(), target = o.target.trim(), profile = o.profile.trim() || "general";
  if (!image) return { error: "an image is needed, e.g. busybox" };
  const targets = targetCandidates(cs).map((c) => c.value);
  if (target && !targets.includes(target)) return { error: `no container "${target}" to target (${targets.join(", ") || "none"}; empty = none)` };
  if (!(debugProfiles as readonly string[]).includes(profile)) return { error: `unknown profile "${profile}" (${debugProfiles.join(", ")})` };
  const v = checkVolumes(o.volumes, !!target, "without one");
  if ("error" in v) return v;
  return { opts: { image, target: target || "-", profile, volumes: v.volumes } };
}

/** The configured volumes default: mirrored unless config.yaml says otherwise. */
export function defaultVolumes(cfg: DebugConfig | undefined): DebugVolumes {
  return cfg?.volumes ?? "mirrored";
}

/**
 * Initial dialog values: the configured image, else the last one that
 * started; the pod's default container as target ("" = none); the
 * configured profile and volumes (mirrored needs a target: else none).
 */
export function initialDebug(cfg: DebugConfig | undefined, cs: ContainerInfo[], recent: string[] = []): DebugOptions {
  const target = cs.find((c) => c.default)?.name ?? cs.find((c) => c.kind !== "ephemeral")?.name ?? "";
  const volumes = defaultVolumes(cfg) === "mirrored" && !target ? "none" : defaultVolumes(cfg);
  return { image: cfg?.image ?? recent[0] ?? "", target, profile: cfg?.profile ?? "general", volumes };
}

/**
 * The containers a debug container can target in every one of several pods
 * (by name), and "-" for none. An empty field is each pod's own default. Pure.
 */
export function commonTargets(pods: ContainerInfo[][]): Candidate[] {
  const [first = [], ...rest] = pods.map((cs) => targetCandidates(cs));
  const common = first.filter((c) => rest.every((cs) => cs.some((x) => x.value === c.value)));
  return [
    ...common.map((c) => ({ value: c.value, label: c.value, detail: pods.every((cs) => cs.find((x) => x.default)?.name === c.value) ? "default of all" : undefined })),
    { value: "-", label: "-", detail: "none: no shared processes" },
  ];
}

/** The many-pods dialog's values as Go takes them: empty target = each pod's default (""), "-" = none. Pure. */
export function checkDebugMany(o: DebugOptions, pods: ContainerInfo[][]): { opts: DebugOptions } | { error: string } {
  const image = o.image.trim(), target = o.target.trim(), profile = o.profile.trim() || "general";
  if (!image) return { error: "an image is needed, e.g. busybox" };
  const targets = commonTargets(pods).map((c) => c.value);
  if (target && !targets.includes(target)) return { error: `not every pod has a container "${target}" (${targets.filter((t) => t !== "-").join(", ") || "none in common"}; empty = each pod's default, - = none)` };
  if (!(debugProfiles as readonly string[]).includes(profile)) return { error: `unknown profile "${profile}" (${debugProfiles.join(", ")})` };
  const v = checkVolumes(o.volumes, target !== "-", "empty = each pod's default; with -");
  if ("error" in v) return v;
  return { opts: { image, target, profile, volumes: v.volumes } };
}
