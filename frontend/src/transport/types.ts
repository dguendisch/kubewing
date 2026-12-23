import type { GCloudLoginOffer } from "./gcloud";
// Mirrors internal/view/frame.go and internal/bridge/bridge.go.
import type { Menu as AppMenu } from "../keys/appMenu";
/** restarts: a pod's server column "3 (<RFC 3339>)", shown as "3 (5m ago)" (Go's pipeline.TypeRestarts). */
export type ColumnType = "" | "number" | "bytes" | "age" | "restarts";

export interface ColumnInfo {
  name: string;
  type?: ColumnType;
  /** Source of a custom or node-exporter column, shown on header hover. */
  path?: string;
  expr?: string;
  nodeExporter?: NodeExporterColumn;
  /** The MATCH column of a full-YAML search: where the row's object hit (not a column of the resource). */
  find?: boolean;
  /** The CHANGES column: updates per object since recording began (RowData.activity). */
  changes?: boolean;
}

export type Mark = "" | "added" | "deleted";

export interface RowData {
  key: string;
  cells: string[];
  /** Extra details for individual cells, keyed by column index. */
  tooltips?: Record<number, string>;
  mark?: Mark;
  changed?: number[];
  hidden?: boolean;
  /** For the CHANGES column: when the object changed over the recording, in equal time spans, each 0 (not) to 8 (its busiest). */
  activity?: number[];
  /** Marked for an action on many rows (Transport.mark). */
  marked?: boolean;
}

export interface Status {
  synced: boolean;
  /** An initial list or reload is active, even if cached rows exist. */
  loading?: boolean;
  objects: number;
  error?: string;
  /** Objects the CEL filter failed on (a missing field is a plain no-match). */
  filterErrors?: number;
  filterError?: string;
  /** The source records history (shared by its splits): the detail diff steps through versions. */
  recording?: boolean;
  /** Recording is off, but what was recorded from … to is kept (RFC 3339). */
  keptFrom?: string;
  keptTo?: string;
  /** Time-travel: the pane shows its objects as of this moment (RFC 3339); unset = live. */
  at?: string;
  /** Live changes of the pane's rows since it went there. */
  behind?: number;
  /** The pane shows metric columns but there is no usage (no metrics-server, forbidden …). */
  metricsError?: string;
  /** The pane shows a node's requests/limits columns and their pods are still being listed. */
  allocLoading?: boolean;
  /** Why the requests/limits columns are empty (the pods can't be listed). */
  allocError?: string;
  /** The active list's progress: loaded of loadTotal objects; unset when finished or the API server doesn't say (a filtered list, before its first page). */
  loaded?: number;
  loadTotal?: number;
  /** A listing (everything in a namespace): listed once, not watched; ⌘R lists again. */
  snapshot?: boolean;
  /** When the last listing finished (RFC 3339); unset while the first runs. */
  listedAt?: string;
  /** A listing running: listing of listTypes resource types answered. */
  listing?: number;
  listTypes?: number;
  /** Resource types the last listing couldn't list (see Transport.skipped). */
  skipped?: number;
  /** Rows marked for an action on many rows. */
  marked?: number;
  /** What hide healthy hides here ("pods that are Running …", the health rule's title); unset = no rule for the kind. */
  healthy?: string;
}

/** A resource type a listing couldn't list, and why (forbidden, an aggregated API down). */
export interface SkippedType {
  resource: string;
  reason: string;
}

/** Mirrors view.Timeline: what a pane can travel over (RFC 3339 times). */
export interface Timeline {
  horizon: string;
  newest: string;
  /** The moment shown; unset = live. */
  at?: string;
  /** Moments a row of the pane changed, ascending. */
  changes: string[];
  /** The source's recorded history: estimated bytes (all its objects) and its budget. */
  bytes: number;
  budget: number;
  /** When recording stopped; unset = it's on. */
  stopped?: string;
  /** The change shown; unset: live, or nothing changed up to then. */
  step?: TravelStep;
}

/** Mirrors view.StepInfo: the newest change of the pane's rows at or before the moment shown. */
export interface TravelStep {
  /** When it happened: the moment shown, or before it. */
  at: string;
  /** How many rows changed then; the rest describes the first of them. */
  rows: number;
  key: string;
  namespace?: string;
  name: string;
  /** Its index in the table; -1: the filter hides it at this moment. */
  row: number;
  what: "added" | "deleted" | "changed";
  /** `path: old → new`, the telling ones first, a few of `fields`; if no field did, the server's table columns that changed (`NODE column: old → new`). */
  changes?: string[];
  fields?: number;
}

/** Mirrors view.LogEntry: one change of one object (what, changes and fields as TravelStep's). */
export type ChangeLogEntry = Pick<TravelStep, "at" | "key" | "namespace" | "name" | "what" | "changes" | "fields">;

/** Mirrors view.LogRequest: key: of one object; limit: the newest so many; rev: the last answer's. */
export interface ChangeLogRequest {
  key?: string;
  limit: number;
  rev?: string;
}

/** Mirrors view.ChangeLog: a pane's changes, newest first; same: nothing new since the request's rev (the rest is empty). */
export interface ChangeLog {
  rev: string;
  same?: boolean;
  total: number;
  entries: ChangeLogEntry[];
  /** The moment the table shows (unset = live), and the change it describes there. Always answered, as is the recording's state (see Status). */
  at?: string;
  stepAt?: string;
  stepKey?: string;
  recording?: boolean;
  keptFrom?: string;
  keptTo?: string;
}

/** Mirrors view.FieldHistory: one field's values over a row's history. */
export interface FieldHistory {
  path: string;
  changes: { at: string; value?: string; absent?: boolean; version: number }[];
}

/** A field path step (mirrors fieldpath.Step); opaque to the UI, sent back as received. */
export interface PathStep {
  key?: string;
  by?: string;
  val?: string;
  index?: number;
  list?: boolean;
}

/** Mirrors view.DecodeLevel: a field and the chain applied to its value (see view/decode.go). */
export interface DecodeLevel {
  /** The field's line (0-based) while path is unset: of the object's YAML, or of the level above's decoded text. */
  line: number;
  path?: PathStep[];
  doc?: number;
  /** null: detect the chain (the answer has it). */
  steps: string[] | null;
  raw?: boolean;
}

/** Mirrors view.DecodeRequest. */
export interface DecodeRequest {
  key: string;
  which: "yaml" | "norm";
  to: number;
  diff?: boolean;
  /** A rollout history's two marked revisions: the diff is of key's and this one's (see objectPair). */
  against?: string;
  levels: DecodeLevel[];
}

/** Mirrors view.EditDecodeRequest: a field of an editor's text (the object's YAML, or a level's decoded text) to edit decoded. */
export interface EditDecodeRequest {
  text: string;
  language: "yaml" | "json";
  /** The field's line (0-based) while path is unset. */
  line: number;
  path?: PathStep[];
  doc?: number;
  /** null: detect the chain. */
  steps: string[] | null;
  /** text is the object's YAML (a Secret's data is base64 by definition). */
  object?: boolean;
}

/** Mirrors view.EditDecoded: the field decoded for editing, or why it can't be. */
export interface EditDecoded {
  path: PathStep[];
  doc: number;
  label: string;
  steps: string[];
  kind: "yaml" | "json" | "pem" | "text" | "";
  text: string;
  language: "yaml" | "json" | "plaintext" | "";
  compact?: boolean;
  refused?: string;
}

/** Mirrors view.EditEncodeRequest: an edited level (value) put back into the text above, as it was encoded in opened. */
export interface EditEncodeRequest {
  text: string;
  opened: string;
  language: "yaml" | "json";
  path: PathStep[];
  doc?: number;
  steps: string[];
  object?: boolean;
  value: string;
}

/** Mirrors view.Decoded: the last level's field decoded (and, for a diff, the version before's). */
export interface Decoded {
  levels: DecodeLevel[];
  path: string;
  steps: string[] | null;
  kind: "jwt" | "pem" | "json" | "yaml" | "text" | "binary" | "";
  text: string;
  language: "yaml" | "json" | "plaintext" | "";
  size: number;
  absent?: boolean;
  /** Why the field can't be decoded (a map, plain text …): an answer, not an error; the rest is unset. */
  refused?: string;
  prev?: { text: string; absent?: boolean; error?: string };
  diff?: DiffInfo;
}

export interface Frame {
  seq: number;
  columns?: ColumnInfo[];
  total: number;
  offset: number;
  order: string[];
  rows?: RowData[];
  status?: Status;
}

export interface FramePayload {
  pane: string;
  frame: Frame;
}

export interface OpenResult {
  pane: string;
  /** Resolved context name ("" in the pipeline = current context). */
  context: string;
  kind: string;
  resource: string;
  namespaced: boolean;
  /** Resource type column settings are kept by (pods, deployments.apps). */
  type: string;
  /** resource exists in several groups: only type tells them apart. */
  ambiguous?: boolean;
  /** The type's default sort, applied because the pipeline had none (events: "LAST SEEN"). */
  sort?: string;
}

/** Mirrors pipeline.Column: a custom column (path or expr), else a server column by name. */
export interface ColumnSpec {
  name: string;
  path?: string;
  expr?: string;
  type?: ColumnType;
}

/** Mirrors config.TypeView: a resource type's columns (none = server defaults) and dragged widths. */
export interface TypeView {
  columns?: ColumnSpec[];
  nodeExporter?: NodeExporterColumn[];
  widths?: Record<string, number>;
  /** Display names keyed by upper-cased column identity, also kept while hidden. */
  titles?: Record<string, string>;
  /** Where the usage (metrics) and requests/limits (allocation) columns were when turned off; unset = the default place. */
  metrics?: MetricsPlace;
  allocation?: MetricsPlace;
  /** Where the CHANGES column goes (unset = right after NAME), and whether it's hidden; it's there only while something is recorded. */
  changes?: MetricsPlace;
  hideChanges?: boolean;
}

/** Mirrors config.MetricsPlace: after this column ("" = first), the shown ones in their order. */
export interface MetricsPlace {
  after: string;
  order?: string[];
}

/** Metric columns switched on and off together: usage (m) or a node's requests/limits (⇧M). */
export type MetricGroup = "usage" | "alloc";

export type ConditionGroup = "conditions" | "constraints";

/** Mirrors view.ColumnOption: a column the column dialog offers. */
export interface ColumnOption {
  name: string;
  type?: ColumnType;
  /** > 0: a server column kubectl shows only with -o wide. */
  priority?: number;
  shown: boolean;
  path?: string;
  expr?: string;
  /** A configured server column this resource doesn't have. */
  missing?: boolean;
  /** A metric column: "usage" (kubectl top, polled while shown) or "alloc" (a node's requests/limits, summed from its pods); "changes": the CHANGES column, listed at its place also while nothing is recorded. */
  metric?: MetricGroup | "changes";
  nodeExporter?: NodeExporterColumn;
  /** A condition or constraint column from status, looked up by type. */
  conditionGroup?: ConditionGroup;
}

/** Mirrors view.ColumnChoices. */
export interface ColumnChoices {
  options: ColumnOption[];
  /** The columns shown without settings, in order. */
  defaults: string[];
  /** Bulk switches for groups present in discovered or saved columns. */
  conditionGroups?: ConditionGroup[];
  nodeExporter?: boolean;
}

export interface Detail {
  key: string;
  name: string;
  yaml: string;
  prevNorm?: string;
  curNorm: string;
  deleted?: boolean;
  /** Which versions prevNorm → curNorm are; absent if the history has nothing for the row. */
  diff?: DiffInfo;
}

/** Mirrors view.DiffInfo: a detail diff's place in the object's history. Versions count up per object. */
export interface DiffInfo {
  /** 0: `to` is the oldest kept version, nothing before it. */
  from: number;
  to: number;
  fromAt?: string;
  toAt: string;
  /** The versions kept (at most a few dozen). */
  first: number;
  last: number;
  /** What changed from → to, as `path: old → new`. */
  changes?: string[];
  /** A rollout history: from/to/first/last are positions among the workload's revisions, these their revision numbers (from/toAt: created). */
  revisions?: boolean;
  fromRevision?: number;
  toRevision?: number;
}

export interface ContextList {
  contexts: string[];
  current: string;
  /** Namespace a context sets in the kubeconfig, for those that set one. */
  namespaces?: Record<string, string>;
  /** The files of a terminal's own kubeconfig (its contexts are clusters like "@1/dev"); unset: kubewing's own. */
  kubeconfig?: string[];
}

/**
 * Go's zero time.Time, as it sends it: an entry built here (never used) must
 * send it too, since Go can't parse "" as a time and refuses the whole call.
 */
export const neverUsed = "0001-01-01T00:00:00Z";

/** Mirrors bridge.ClusterEntry: a cluster the ⌘⇧O dialog offers, a kubeconfig's context or a Gardener target. */
export interface ClusterEntry {
  /** A kubeconfig's files (none: ~/.kube/config) and context ("" = its current one). */
  kubeconfig?: string[];
  context?: string;
  /** Gardener target: garden identity, project (or its namespace), shoot, its control plane; or a seed (no shoot). */
  garden?: string;
  project?: string;
  namespace?: string;
  shoot?: string;
  controlPlane?: boolean;
  seed?: string;
  /** RFC 3339; zero for gardens and matches (neverUsed, never ""). */
  used: string;
  /** recent: opened before; gardenctl: a gardenctl session's target; match: a pattern matched the text; garden: a garden; jump: ⌘J's clusters; favorite: starred, neither recent nor a garden; pane: the cluster of a pane ⌘B was pressed in. */
  from: "recent" | "gardenctl" | "match" | "garden" | "jump" | "favorite" | "pane";
  /** The context name kubewing gives it (safety rules match on it), if known before it's opened. */
  name?: string;
  rule: SafetyRule;
  /** Why it can't be opened. */
  disabled?: string;
  /** A shoot's other plane (its control plane, or the shoot of a control plane): one line, toggled. */
  alt?: ClusterEntry;
  /** A shoot line's Shoot object in its garden: the garden in the shoot's project, landing on the shoots narrowed to it. */
  inGarden?: ClusterEntry;
  /** Where it lands once opened; unset: as any pick. */
  land?: JumpTarget;
  /** Its line is starred (favorites.yaml; a shoot with its control plane). */
  favorite?: boolean;
  /** A favorite's nickname, typed in ⌘⇧O (matches it first). */
  nickname?: string;
  /** Where a favorite opens; unset: as any pick (⌘O over the empty pane). */
  start?: ClusterStart;
}

/** Mirrors config.Start: a favorite's namespace ("*" all; a control plane always starts in its shoot's) and resource listed right away. */
export interface ClusterStart {
  namespace?: string;
  resource?: string;
}

/**
 * Mirrors bridge.Location: where a pane is, for its header. plane unset: not
 * a Gardener cluster kubewing knows (the header shows the context name).
 */
export interface Location {
  /** The landscape: the garden's identity. */
  garden?: string;
  plane?: "shoot" | "controlPlane" | "seed" | "garden";
  project?: string;
  shoot?: string;
  /** The seed a shoot or control plane runs on, or the seed shown. */
  seed?: string;
  /** managed: a shoot of project garden (seedShoot, running on seedHost); unmanaged: registered with a kubeconfig of its own; unset: not known. */
  seedKind?: "managed" | "unmanaged";
  seedShoot?: string;
  seedHost?: string;
  /** The shoot shown is this managed seed's. */
  isSeed?: string;
}

/** Mirrors bridge.ClusterList. */
export interface ClusterList {
  /** Opened before and gardenctl sessions' targets, the latest first. */
  recent: ClusterEntry[];
  /** Starred, but neither recent nor gardens: in favorites.yaml's order. */
  favorites?: ClusterEntry[];
  gardens: ClusterEntry[];
  /** gardenctl-v2.yaml unreadable, a broken pattern, favorites.yaml's problems. */
  errors?: string[];
}

/** Mirrors bridge.ClusterOpen: where an opened cluster starts, or the targets to choose from. */
export interface ClusterOpen {
  cluster: string;
  namespace?: string;
  choices?: ClusterEntry[];
}

/** Mirrors app.Launch: a later launch from a terminal, opened as a tab on its kubeconfig. */
/** One version's release notes (Markdown: its Changelog.md section). */
export interface UpdateNote {
  version: string;
  date?: string;
  prerelease?: boolean;
  body: string;
  url?: string;
}

/** A newer version (internal/update.Offer). */
export interface UpdateOffer {
  version: string;
  prerelease?: boolean;
  /** The offered version's and every final's in between, newest first. */
  notes: UpdateNote[];
  /** The release page. */
  url: string;
  size: number;
}

/** The updater's state (internal/update.Status), pushed on every change. */
export interface UpdateStatus {
  current: string;
  /** A release build: development builds never get offers. */
  released: boolean;
  /** Automatic check interval in days, 0 = off. */
  checkDays: number;
  checking?: boolean;
  offer?: UpdateOffer;
  skipped?: string;
  /** The version the dialog last opened by itself for (once per version). */
  announced?: string;
  lastCheck?: string;
  error?: string;
  /** Why "update" only opens the release page; unset = it installs in place. */
  cannotInstall?: string;
  installing?: "download" | "verify" | "install" | "restart";
  progress?: number;
}

export interface Launch {
  cluster: string;
  namespace?: string;
  /** The terminal's kubeconfig couldn't be read. */
  error?: string;
}

/** Mirrors bridge.Rect: a window's frame on screen (points, top-left origin). */
export interface ScreenRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Mirrors bridge.WindowInfo. */
export interface WindowInfo {
  name: string;
  bounds: ScreenRect;
}

/** Mirrors bridge.PointerInfo: the mouse during a drag, and the kubewing window frontmost under it. */
export interface PointerInfo {
  x: number;
  y: number;
  window?: string;
  inX?: number;
  inY?: number;
  /** Another app's window is in front there. */
  other?: boolean;
}

/** Mirrors bridge.WindowMessage: one window's frontend to another's. */
export interface WindowMessage {
  from: string;
  kind: string;
  data?: unknown;
}

/** Mirrors bridge.Draft: a filter bar edit not applied yet. */
export interface Draft {
  field: "filter" | "labels";
  value: string;
}

/** Mirrors view.Preview: what a draft would show, without applying it. */
export interface Preview {
  matched: number;
  objects: number;
  /** Lower bound: a wider label selector may match objects not loaded yet. */
  atLeast?: boolean;
  errors?: number;
  error?: string;
  /** Can't be applied (parse error, not a bool). */
  invalid?: boolean;
  /** 0-based position of a parse error, or -1. */
  column: number;
}

/** Mirrors bridge.FieldKeys / view.FieldKey: keys at a path across a pane's objects. */
export interface FieldKeys {
  keys: { key: string; type: string; count: number }[];
  objects: number;
}

/** Mirrors bridge.LabelCounts: label keys or a key's values, with how many of objects have them. */
export interface LabelCounts {
  items: { value: string; count: number }[];
  objects: number;
}

/** Mirrors source.ResourceType. */
export interface ResourceType {
  name: string;
  group: string;
  version: string;
  kind: string;
  singular?: string;
  shortNames?: string[];
  namespaced: boolean;
}

/** Mirrors bridge.ObjectNames: a type's objects for the palette's name completion. */
export interface ObjectNames {
  names: { namespace?: string; name: string }[];
  loading?: boolean;
  error?: string;
  /** More than were sent: narrow down (a namespace). */
  truncated?: boolean;
}

/** Mirrors source.ConnectProgress: how far a context's connection got. */
export interface ConnectProgress {
  /** login: the credential plugin runs; connect: no answer from the API server yet; load: it answers. */
  step: "login" | "connect" | "load";
  /** The credential plugin; without one there's no login step. */
  plugin?: string;
  host?: string;
  /** How long the step has been running, or took. */
  loginMs?: number;
  connectMs?: number;
  /** API group versions fetched one by one; unset when the server sends them all at once. */
  groups?: number;
  groupsTotal?: number;
  receivedBytes?: number;
}

/** Mirrors catalog.Snapshot: completion data for one context. */
export interface Catalog {
  context: string;
  resources: ResourceType[];
  namespaces: string[];
  loading: boolean;
  /** The lists still to come while loading. */
  pending?: ("resources" | "namespaces")[];
  /** Only while loading; changes without gen. */
  progress?: ConnectProgress;
  partial?: boolean;
  errors?: Record<string, string>;
  gen: number;
}

/** Mirrors config.Binding (keybindings.yaml); validated by keymap.mergeBindings. */
export interface UserBinding {
  key: string;
  command: string;
  when?: string[];
}

/** Mirrors config.ContextRule. */
export interface ContextRule {
  match: string;
  label?: string;
  showContextname?: boolean;
  color?: string;
  readOnly?: boolean;
  confirm?: string[];
  strict?: boolean;
}

/** How percentage metrics are drawn; omitted settings use segments. */
export type MetricGaugeStyle = "segments" | "text" | "dial";

/** Where the tab bar is (config.yaml tabs.position): above the panes, or a side bar. */
export type TabsPosition = "top" | "left";

/** Where a new tab goes (config.yaml tabs.newTab): right after the current tab, or last. */
export type NewTabPlacement = "next" | "last";

export interface NodeExporterColumn {
  name: string;
  metric: string;
  labels?: Record<string, string>;
  collector?: string;
  type?: "number" | "bytes";
}

export interface NodeExporterCatalog {
  metrics: { name: string; help?: string; type: string; labels?: Record<string, string[]> }[];
  collectors: string[];
  sampled: number;
  available: number;
  truncated?: boolean;
  warning?: string;
}

export interface ChangesPlace {
  after: string | null;
  hide: boolean;
}

export interface ColumnEdit {
  columns: ColumnSpec[] | null;
  nodeExporter: NodeExporterColumn[];
  titles: Record<string, string>;
  places: Partial<Record<MetricGroup, MetricsPlace | null>>;
  /** The CHANGES column's place (null = right after NAME) and whether it's hidden; unset = unchanged. */
  changes?: ChangesPlace;
}

/** Node-exporter connection and persistent available column definitions. */
export interface NodeExporterConfig {
  namespace: string;
  labelSelector: string;
  port: number;
  path: string;
  interval: string;
  timeout: string;
  concurrency: number;
  columns: NodeExporterColumn[];
}

/** Mirrors config.Effective: the user's ~/.kubewing/ files, as loaded. */
export interface Config {
  dir: string;
  config: { clusters?: { recentLimit: number }; metrics?: { gauges?: MetricGaugeStyle; nodeExporter?: NodeExporterConfig }; theme?: string; font?: FontConfig; diff: { ignore: { path: string; kinds?: string[] }[] }; contexts: ContextRule[]; kubeconfigTrust?: { execAllowlist: { command: string; argsPrefix?: string[]; domains: string[] }[] | null }; gardener?: { unmanagedSeeds?: { garden: string; seed: string; gke?: { cluster: string; region: string; project: string } }[] }; debug?: DebugConfig; opsPod?: OpsPodConfig; editor?: { copyOnSelect?: boolean; wrap?: boolean }; terminal?: { font?: TerminalFontConfig; cursorStyle?: "block" | "bar" | "underline"; cursorBlink?: boolean; scrollback: number; copyOnSelect?: boolean; pasteOnRightClick?: boolean }; logs?: { tail: number; maxStreams: number; buffer: number }; launch?: { wait?: boolean }; tabs?: { position?: TabsPosition; newTab?: NewTabPlacement }; focusFollowsMouse?: boolean; safety?: SafetyDisplay; resource?: ResourceDisplay; plane?: PlaneDisplay; landscape?: LandscapeDisplay };
  keybindings: UserBinding[];
  /** Token name (theme.css without --color-) → color. */
  theme: Record<string, string>;
  errors: string[];
}

/** The files the settings editor edits: config.yaml (⌘,) and keybindings.yaml (⌥⌘,). */
export type EditableFile = "config.yaml" | "keybindings.yaml";

/** Mirrors bridge.ConfigFile: a config file for the settings editor. */
export interface ConfigFile {
  file: EditableFile;
  path: string;
  /** The file's text; for a new config.yaml the starter (every setting commented out), a new keybindings.yaml is empty. */
  text: string;
  exists: boolean;
  /** config.yaml: every setting with its default (or an example) and what it does; keybindings.yaml has none (the frontend's keymap). */
  reference?: string;
}

/** Mirrors config.Font: config.yaml's font. */
export interface FontConfig {
  family?: string;
  size?: number;
  ligatures?: boolean;
}

/** Mirrors config.TerminalFont: shell/log overrides; omitted fields inherit font. */
export type TerminalFontConfig = Pick<FontConfig, "family" | "size">;

/** Mirrors bridge.ConfigCheck: what a config file's text would bring. */
export interface ConfigCheck {
  /** As kubewing would load it; empty = none. */
  problems: string[];
  /** keybindings.yaml: its entries, for the frontend's checks (commands, keys, contexts). */
  keybindings: UserBinding[];
}

/** Mirrors config.Debug: defaults of the debug dialog. */
export interface DebugConfig {
  image?: string;
  profile?: DebugProfile;
  /** "" = mirrored. */
  volumes?: DebugVolumes;
}

/** Mirrors config.OpsPod: defaults of the ops pod dialog. */
export interface OpsPodConfig {
  image?: string;
  namespace?: string;
  chroot?: boolean;
  hostRoot?: boolean;
  hostNetwork?: boolean;
}

/** Mirrors bridge.OpsPodDefaults: the dialog's initial values (last used, else config.yaml, else defaults). */
export interface OpsPodDefaults {
  image: string;
  namespace: string;
  chroot: boolean;
  hostRoot: boolean;
  hostNetwork: boolean;
  /** The settings are the last pod's (history.yaml). */
  remembered?: boolean;
}

/** kubectl debug --profile values (config.DebugProfiles). */
export const debugProfiles = ["general", "baseline", "restricted", "netadmin", "sysadmin"] as const;
export type DebugProfile = (typeof debugProfiles)[number];

/** Which of the pod's volumes a debug container mounts (config.DebugVolumes). */
export const debugVolumes = ["mirrored", "organized", "none"] as const;
export type DebugVolumes = (typeof debugVolumes)[number];

/** Mirrors safety.Rule: the effective safety rule for one context. */
export interface SafetyRule {
  context: string;
  label?: string;
  /** Show the kubeconfig context name in pane headers (default true). */
  showContextname?: boolean;
  color?: string;
  readOnly?: boolean;
  confirm: string[];
  strict?: boolean;
  /** The rule matched the cluster's Gardener landscape, not its context name. */
  byLandscape?: boolean;
}

/** Mirrors config.Safety: how rules show. */
export interface SafetyDisplay {
  /** badge (default): a chip of its own; landscape: a Gardener cluster's landscape crumb becomes the chip. */
  label?: "badge" | "landscape";
  /** Color the pane frame (default true). */
  frame?: boolean;
  /** label: landscape: the landscape's label as a chip (default true); false: just its text in the rule's color. */
  chip?: boolean;
}

/** Mirrors config.Resource: resource names in pane headers. */
export interface ResourceDisplay {
  /** Show an accent-colored chip (default true); false: just the text in the same color. */
  chip?: boolean;
}

/** Mirrors config.Plane: Gardener plane labels in pane headers. */
export interface PlaneDisplay {
  /** Show a colored chip (default true); false: just the icon and text in the same color. */
  chip?: boolean;
}

/** Mirrors config.Landscape: Gardener landscape names in pane headers. */
export interface LandscapeDisplay {
  /** Show a muted chip (default true); safety labels replacing the name follow safety.chip instead. */
  chip?: boolean;
}

export type ActionKind = "delete" | "exec" | "debug" | "opspod" | "edit" | "terminal" | "label" | "annotate" | "scale" | "restart" | "cordon" | "uncordon" | "drain" | "apply";

/** Mirrors safety.Pending: a prepared mutation awaiting (confirmation and) execution. */
export interface Pending {
  token: string;
  summary: string;
  action: { kind: ActionKind; context: string; resource: string; namespace?: string; name: string; uid?: string };
  rule: SafetyRule;
  needsConfirm: boolean;
  /** Strict mode: the text the user must type to confirm. */
  typeToConfirm?: string;
}

/** Mirrors bridge.DeleteOptions: kubectl delete's --cascade (unset = background) and --force, and finalizers patched out before the delete. */
export interface DeleteOptions {
  cascade?: "background" | "foreground" | "orphan";
  force?: boolean;
  removeFinalizers?: boolean;
}

/** Mirrors view.MarkOp: toggle a row (it becomes the anchor), a range from the anchor (from: its key) to index to, all shown, none. */
export type MarkOp = { op: "toggle"; key: string } | { op: "range"; from: string; to: number } | { op: "all" } | { op: "clear" };

/** Mirrors bridge.MarkedRow: a marked row, with what the dialogs of an action on many rows show. */
export interface MarkedRow {
  key: string;
  kind: string;
  name: string;
  namespace?: string;
  replicas?: number;
  containers?: ContainerInfo[];
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  /** Why it can't be restarted; undefined = it can (as RowInfo.restart). */
  restart?: string;
  /** It has pods to tail (as RowInfo.logs). */
  logs?: boolean;
  /** A revision in a rollout history (two of them diff against each other). */
  revision?: boolean;
  /** Its cells as the table shows them, in the pane's column order (copy cells: the table holds only the rows in view). */
  cells?: string[];
}

/** Mirrors safety.Batch + bridge.MarkedBatch: one action prepared for the marked rows, a token each (pending[i] for rows[i]). */
export interface Batch {
  pending: Pending[];
  summary: string;
  kind: ActionKind;
  context: string;
  rule: SafetyRule;
  needsConfirm: boolean;
  /** The count of objects to type (strict mode, big deletes). */
  typeToConfirm?: string;
  rows: MarkedRow[];
  /** Marked rows the action doesn't apply to (scale: no replicas; debug: not a pod; restart: not a deployment, stateful set or daemon set); apply: objects whose dry run fails, left out. */
  skipped?: string[];
}

/** Mirrors bridge.ApplyOpened: an apply pane's cluster, checked. */
export interface ApplyOpened {
  context: string;
}

/** Mirrors bridge.ApplyRequest: an apply pane's text for its cluster; namespace: where namespaced objects naming none go. */
export interface ApplyRequest {
  cluster: string;
  namespace: string;
  yaml: string;
  /** Takes over fields other field managers own, instead of refusing them as conflicts. */
  force?: boolean;
}

/** Mirrors bridge.ApplyObject: one object of an apply and what it does (or did). */
export interface ApplyObject {
  /** Where its document starts in the text (1-based, its first line that isn't a comment). */
  line: number;
  apiVersion: string;
  kind: string;
  name: string;
  namespace?: string;
  /** Unset if it failed (error). "apply": applied, but it couldn't be read first, so created or configured is unknown. */
  op?: "create" | "configure" | "unchanged" | "apply";
  error?: string;
  /** error lists fields other field managers own: force takes them over. */
  conflict?: boolean;
  /** It names a namespace other than the pane's. */
  otherNamespace?: boolean;
}

/** Mirrors bridge.ReconnectResult: how many watches restarted, and a problem it went on despite (an unreachable garden: the previous kubeconfig is used). */
export interface ReconnectResult {
  restarted: number;
  warning?: string;
}

/** Mirrors bridge.ApplyPreview: what an apply would do, as the server's dry run reports it. */
export interface ApplyPreview {
  objects: ApplyObject[];
  /** Every object before and after, a document each under a comment naming it. */
  prevNorm: string;
  curNorm: string;
}

/** Mirrors bridge.EditSession: an opened editor (Go keeps the original it patches against). */
export interface EditSession {
  session: string;
  yaml: string;
}

/** Mirrors bridge.EditPreview: what an edit changes, as the server's dry run reports it. */
export interface EditPreview {
  patch: string;
  prevNorm: string;
  curNorm: string;
  /** The server would store nothing new (e.g. only status was edited). */
  noChange?: boolean;
}

/** Mirrors relations.Target: where a jump lands, in the pane's context ("" namespace = all). */
export interface JumpTarget {
  resource: string;
  namespace?: string;
  labelSelector?: string;
  fieldSelector?: string;
  filter?: string;
  grep?: string;
  hideHealthy?: boolean;
  /** A rollout history: the diff compares revisions (the pipeline's revisions stage). */
  revisions?: boolean;
  /** A rollout history's workload, for the header and title (the filter has only its UID). */
  rolloutOf?: { kind: string; name: string };
}

/** Mirrors relations.Relation: one jump menu entry. */
export interface Relation {
  id: string;
  section: "field" | "namespace" | "owner" | "owned" | "reference" | "events" | "candidate";
  label: string;
  /** The start of label naming the resource type ("replicaset" of "replicaset web-7d4"), set apart in the menu. */
  type?: string;
  kind?: string;
  name?: string;
  /** Owners: 1 = direct, 2 = the owner's owner … */
  depth?: number;
  controller?: boolean;
  /** undefined = nowhere to go (see gone). */
  target?: JumpTarget;
  /** Owned objects found; undefined = not counted. */
  count?: number;
  /** Why an owner can't be jumped to (deleted, recreated). */
  gone?: string;
  /** Qualifies an entry that still works (not checked, not counted). */
  note?: string;
  /** How many fields refer to this object (from 2 on). */
  places?: number;
}

/** Mirrors bridge.FieldMark: a reference value in a YAML text (0-based line, 1-based columns, end exclusive). */
export interface FieldMark {
  line: number;
  col: number;
  endCol: number;
  label: string;
}

/** Mirrors blame.Owner: a field manager owning a field on a line. */
export interface BlameOwner {
  manager: string;
  /** Apply or Update. */
  operation: string;
  subresource?: string;
  /** When it last wrote any of its fields (RFC 3339). */
  time?: string;
}

/** Mirrors bridge.BlameResult: the owners of each line (0-based) of a YAML text, most recent first; missing: the object has no managedFields. */
export interface BlameResult {
  lines: { line: number; owners: BlameOwner[] }[];
  missing?: boolean;
}

/** Mirrors bridge.Relations: the jump menu of one row. */
export interface Relations {
  kind: string;
  name: string;
  namespace?: string;
  items: Relation[];
  /** Inferred manager matches, not an object's relations. */
  candidates?: boolean;
  /** The owned scan can look for any kind owned by this object. */
  scan?: boolean;
  /** The scan spans all namespaces and cluster-scoped types (asks first). */
  scanAll?: boolean;
  /** A Gardener shoot's or seed's clusters (rows of a garden). */
  clusters?: ClusterJump[];
  /** observabilityLinks has a shoot's to list (a shoot's row, or any row of a pane on a shoot). */
  observability?: boolean;
  /** items has the direct owners unchecked: relationOwners has them checked, with the chain above. */
  ownersPending?: boolean;
}

/** Mirrors gardener.Dashboard: an observability UI among a shoot's ("Prometheus") or its managed seed's ("Seed Prometheus") advertised addresses. */
export interface ObservabilityLink {
  label: string;
  url: string;
}

/** Mirrors bridge.ObservabilityGroup: one cluster's links (a namespaced shoot's, the shoot's, its seed's); note says why it has none. */
export interface ObservabilityGroup {
  label: string;
  of: string;
  links: ObservabilityLink[];
  note?: string;
}

/** Mirrors bridge.ObservabilityLinksResult. */
export interface ObservabilityLinks {
  groups: ObservabilityGroup[];
}

/** Mirrors bridge.ClusterJump: ⌘J to a shoot, its control plane or a seed, opened as a ⌘⇧O pick (resolved only when chosen). */
export interface ClusterJump {
  id: string;
  label: string;
  /** The start of label naming the kind of cluster ("shoot", "control plane", "seed"). */
  type?: string;
  entry: ClusterEntry;
  /** Where the opened cluster lands (namespace unset: the one it opens in); unset: listing nothing, ⌘O over it. */
  target?: JumpTarget;
}

/** Mirrors bridge.OwnedScanResult. */
export interface OwnedScan {
  items: Relation[];
  scanned: number;
  skipped?: number;
  skipReason?: string;
}

/** Mirrors bridge.RowInfo: identity and capabilities of one row (no object content). */
export interface RowInfo {
  rbac?: boolean;
  key: string;
  kind: string;
  name: string;
  namespace?: string;
  deleted?: boolean;
  hasPrev?: boolean;
  /** With recorded history: how many changes of the row are kept (the diff steps through them). */
  changes?: number;
  /** A revision in a rollout history: its diff compares it with the revision before (hasPrev: there is one). */
  revisions?: boolean;
  /** The row has a rollout history (a deployment, stateful set or daemon set, or what one of them runs). */
  history?: boolean;
  pod?: boolean;
  /** A v1 Service: port-forward goes to one of its pods. */
  service?: boolean;
  /** The row can produce logs: a pod, or a workload/node/namespace with pods. */
  logs?: boolean;
  containers?: string[];
  /** Every container exec can enter, for the picker. */
  containerInfo?: ContainerInfo[];
  ports?: number[];
  /** The declared container ports, or a service's ports, in spec order (port-forward completion). */
  portInfo?: PortInfo[];
  /** spec.replicas of a scalable row (deployments, stateful sets, custom resources with a scale subresource). */
  replicas?: number;
  /** Why kubectl rollout restart doesn't apply; undefined = it does (an unpaused deployment, a stateful set, a daemon set). */
  restart?: string;
  /** The kind is one rollout restart knows (an apps/v1 deployment, stateful set or daemon set), even if restart says why not now. */
  rollout?: boolean;
  /** A v1 Node (cordon, drain); cordoned: its spec.unschedulable. */
  node?: boolean;
  cordoned?: boolean;
}

/** Mirrors bridge.MetaChanges: labels or annotations to set, keys to remove. */
export interface MetaChanges {
  set?: Record<string, string>;
  remove?: string[];
}

/** Mirrors bridge.RowMeta. */
export interface RowMeta {
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
}

/** Mirrors bridge.ContainerInfo. */
export interface ContainerInfo {
  name: string;
  /** sidecar: an init container with restartPolicy Always; ephemeral: kubectl debug. */
  kind: "container" | "init" | "sidecar" | "ephemeral";
  /** From the pod status; undefined = not reported. */
  state?: "running" | "waiting" | "terminated";
  reason?: string;
  /** The one exec picks without a choice. */
  default?: boolean;
}

/** Mirrors bridge.PortInfo: a declared container port, or a service port. */
export interface PortInfo {
  port: number;
  name?: string;
  protocol?: string;
  container?: string;
  /** A service port's target port: a number or a container port name. */
  target?: string;
}

/** Mirrors bridge.DescribeResult: one describe run plus, from the previous look, a normalized pair to diff. */
export interface DescribeResult {
  text: string;
  prevNorm?: string;
  curNorm?: string;
  /** When the previous look was taken (RFC 3339). */
  prevAt?: string;
}

/** Mirrors bridge.ExecResult. */
export interface ExecResult {
  session: string;
  container: string;
  pod: string;
  context: string;
  containers: string[];
}

/** Mirrors bridge.DebugOptions. */
export interface DebugOptions {
  image: string;
  /** "" = the pod's default container, "-" = none. */
  target: string;
  /** "" = general. */
  profile: string;
  /** One of debugVolumes; "" = none. */
  volumes: string;
}

/** Mirrors bridge.DebugResult. */
export interface DebugResult {
  session: string;
  /** The new ephemeral container. */
  container: string;
  target?: string;
  image: string;
  pod: string;
  context: string;
}

/** Mirrors bridge.NodeInfo: one node for the ops pod dialog's completion. */
export interface NodeInfo {
  name: string;
  /** The Ready condition (True, False, Unknown). */
  ready?: string;
  unschedulable?: boolean;
  pool?: string;
  zone?: string;
}

/** Mirrors bridge.NodeList: from the shared nodes watch (an open nodes pane's data). */
export interface NodeList {
  context: string;
  nodes: NodeInfo[];
  /** The watch hasn't listed yet: ask again. */
  loading?: boolean;
  error?: string;
}

/** Mirrors bridge.OpsPodOptions. */
export interface OpsPodOptions {
  image: string;
  /** "" = default (with a PV: its claim's). */
  namespace: string;
  hostRoot: boolean;
  /** The shell runs in /host (implies hostRoot). */
  chroot: boolean;
  hostNetwork: boolean;
  /** A persistent volume mounted at mountPath ("" = none; path default /pv). */
  pv?: string;
  mountPath?: string;
  readOnly?: boolean;
  /** The pod as edited in the dialog: created instead of the options' pod. */
  yaml?: string;
}

/** Mirrors bridge.PVInfo. */
export interface PVInfo {
  name: string;
  phase?: string;
  /** The bound claim, namespace/name. */
  claim?: string;
  capacity?: string;
  storageClass?: string;
  accessModes?: string[];
}

/** Mirrors bridge.PVList: from the shared persistentvolumes watch. */
export interface PVList {
  context: string;
  pvs: PVInfo[];
  loading?: boolean;
  error?: string;
}

/** Mirrors bridge.OpsPodResult. */
export interface OpsPodResult {
  session: string;
  pod: string;
  namespace: string;
  node: string;
  image: string;
  context: string;
  settings?: string;
}

/** Mirrors bridge.TerminalResult: a started local terminal. */
export interface TerminalResult {
  session: string;
  context: string;
  /** The shell's kubeconfig namespace; unset = the context's own. */
  namespace?: string;
}

/** Mirrors source.DrainOptions: kubectl drain's flags. */
export interface DrainOptions {
  ignoreDaemonSets?: boolean;
  deleteEmptyDirData?: boolean;
  force?: boolean;
  disableEviction?: boolean;
  /** Seconds; unset = each pod's own. */
  gracePeriod?: number;
  /** Seconds; unset or 0 = none. */
  timeout?: number;
}

/** Mirrors bridge.DrainResult: a started drain, its lines and end coming as the session's output and exit. */
export interface DrainResult {
  session: string;
  node: string;
  context: string;
}

/** Mirrors bridge.SessionPayload: output (base64) or, last, the exit. */
export interface SessionPayload {
  id: string;
  /** Numbers the session's events (1, 2 …); a pane moving to another window splits them at Reassign's number. */
  seq?: number;
  data?: string;
  /** "0", an exit code, or an error message. */
  exit?: string;
}

/** Mirrors logs.Line: one log line of a stream (its id), timestamp split off. */
export interface LogLine {
  stream: string;
  ts?: string;
  text: string;
}

/** Mirrors logs.Stream: one followed container. */
export interface LogStream {
  id: string;
  pod: string;
  namespace: string;
  container: string;
  /** Stable per-pod color index (0…5). */
  color: number;
  state: "following" | "ended" | "limited" | "excluded";
}

/** Mirrors bridge.LogsPayload: a log session's stream set and/or line batch. */
export interface LogsPayload {
  id: string;
  /** As SessionPayload.seq. */
  seq?: number;
  streams?: LogStream[];
  /** The container names of the tail's current pods, followed or not; sent when they change. */
  containers?: string[];
  lines?: LogLine[];
  /** Lines dropped since the last event (batch overflow). */
  dropped?: number;
  /** A completed read or closed session; cleared when following resumes. */
  exit?: string;
  /** Set when following is paused or resumed; clears the previous exit. */
  follow?: boolean;
}

/** Mirrors bridge.LogsOptions: the log dialog's choices. */
export interface LogsOptions {
  /** Unset = every container. */
  containers?: string[];
  /** Lines back per container; 0 = the configured logs.tail. */
  tail?: number;
  /** A Go duration ("10m"): start that long ago instead of tail lines back. */
  since?: string;
  /** The whole log. */
  all?: boolean;
  follow: boolean;
  /** The previous, terminated instance of each container (kubectl logs -p): read once, whatever follow says. */
  previous?: boolean;
  /** Narrows the tail to one of its pods (a pane per pod). */
  only?: PodRef;
}

/** Mirrors bridge.LogsTargets: what the dialog offers for a tail. */
export interface LogsTargets {
  title: string;
  containers: string[];
  /** The configured logs.tail. */
  tail: number;
  /** Marked rows left out of a marked tail (no pods to tail). */
  skipped?: string[];
  /** The pods it would follow now, sorted (a pane per pod). */
  pods: PodRef[];
}

/** Mirrors bridge.PodRef. */
export interface PodRef {
  namespace: string;
  name: string;
}

/** What a log tail follows: the row's pods, every pod the pods pane shows, or the marked rows' pods. */
export type LogsScope = "row" | "pane" | "marked";

/** Mirrors bridge.LogsResult. */
export interface LogsResult {
  session: string;
  context: string;
  /** What is tailed, for the pane header ("api-0", "deploy/etcd", "pods · ns"). */
  title: string;
}

export type PortForwardStatus = "active" | "reconnecting" | "lost";

/** Mirrors bridge.PortForwardInfo. */
export interface PortForward {
  id: string;
  context: string;
  namespace: string;
  /** The pod forwarded to; for a service, the one it picked (the last one, while lost). */
  pod: string;
  /** Set when started on a service. */
  service?: string;
  /** remote is the pod's port; service the service port it stands for (service forwards). */
  ports: { local: number; remote: number; service?: number }[];
  /** reconnecting: lost its connection, being re-established; lost: waits for a retry by hand (portForward.reconnect off). */
  status: PortForwardStatus;
  /** Why it was lost, then the last failed attempt's error; unset while active. */
  error?: string;
  /** Failed attempts since it was lost. */
  attempts?: number;
}

/** The only API the frontend uses to talk to Go. */
export interface Transport {
  open(pipelineYAML: string): Promise<OpenResult>;
  update(pane: string, pipelineYAML: string): Promise<void>;
  /** Evaluates a draft filter/label selector against the pane's objects; changes nothing. */
  preview(pane: string, draft: Draft): Promise<Preview>;
  /** Keys at a dot path ("" = top level) across the pane's objects, for CEL completion. */
  /** Keys at a path: one step per key, as in the object ([] = top level). */
  fieldKeys(pane: string, path: string[]): Promise<FieldKeys>;
  /**
   * Label keys (key "") or a key's values, most common first, among the pane's source objects that match
   * others (the draft's other requirements): label selector completion, not limited by the applied selector.
   */
  labels(pane: string, key: string, others: string): Promise<LabelCounts>;
  /** The pane's columns for the column dialog: shown ones in order, then the other server columns. */
  columnChoices(pane: string): Promise<ColumnChoices>;
  /** Every resource type's column settings, by type. */
  columnConfigs(): Promise<Record<string, TypeView>>;
  /** Saves a type's shown columns (null = defaults) and applies them to its panes; rejects an invalid column. */
  saveColumns(type: string, edit: ColumnEdit): Promise<void>;
  nodeExporterCatalog(pane: string): Promise<NodeExporterCatalog>;
  setTypeColumns(type: string, columns: ColumnSpec[] | null): Promise<void>;
  /** setTypeColumns for the metrics switch, saving where the metric columns were too (null = right after NAME). */
  setTypeMetrics(type: string, group: MetricGroup, columns: ColumnSpec[] | null, place: MetricsPlace | null): Promise<void>;
  /** Shows or hides a type's CHANGES column (it's there only while something is recorded). */
  setTypeChanges(type: string, show: boolean): Promise<void>;
  /** Where a type's CHANGES column goes, as setTypeMatch. */
  setTypeChangesPlace(type: string, after: string | null): Promise<void>;
  /** Saves a type's dragged column widths (null = defaults). */
  setColumnWidths(type: string, widths: Record<string, number> | null): Promise<void>;
  /** Where a type's MATCH column (the full-YAML search's) goes: after that column ("" = first); null = right after NAME. */
  setTypeMatch(type: string, after: string | null): Promise<void>;
  /** Saves display names without changing column identities (null = original names). */
  setColumnTitles(type: string, titles: Record<string, string> | null): Promise<void>;
  setViewport(pane: string, offset: number, limit: number): Promise<void>;
  resync(pane: string): Promise<void>;
  /** A row's detail; `to` diffs that version against the one before (omitted / 0 = the newest). */
  object(pane: string, key: string, to?: number): Promise<Detail>;
  /** In a rollout history: two revisions diffed, the older's pod template against the newer's, in either order. */
  objectPair(pane: string, key: string, against: string): Promise<Detail>;
  /** Starts or stops history recording for the pane's source (every split on it). Stopped, what was recorded is kept until it's started again. */
  setRecording(pane: string, on: boolean): Promise<void>;
  /** Shows the pane as of `at` (RFC 3339; "" = live); starts recording if there is no history. */
  setTime(pane: string, at: string): Promise<Timeline>;
  /** setTime for a row: the timeline describes that one, if it changed then. */
  setTimeAbout(pane: string, at: string, key: string): Promise<Timeline>;
  /** Stops recording and drops what was recorded. */
  discardRecording(pane: string): Promise<void>;
  /** The newest changes of the pane's rows. */
  changeLog(pane: string, req: ChangeLogRequest): Promise<ChangeLog>;
  /** The window showing a server pane ("" = it's closed). */
  paneWindow(pane: string): Promise<string>;
  /** To the next (1) or previous (-1) change of the pane's rows. */
  step(pane: string, dir: number): Promise<{ moved: boolean; timeline: Timeline }>;
  /** step over the changes of one row alone. */
  stepRow(pane: string, key: string, dir: number): Promise<{ moved: boolean; timeline: Timeline }>;
  timeline(pane: string): Promise<Timeline>;
  /** The moments one row changed (RFC 3339), ascending. */
  rowChanges(pane: string, key: string): Promise<string[]>;
  /** How the field on a line (0-based) of the row's normalized YAML went (version `to`, 0 = the one shown). */
  /** which: the text the line is of, the YAML view's ("yaml") or the diff's normalized one ("norm"). */
  fieldHistory(pane: string, key: string, to: number, line: number, which: "yaml" | "norm"): Promise<FieldHistory>;
  /** A row's field decoded (⏎ in the YAML): base64, brotli, gzip, then JWT, PEM, JSON/YAML; decoded again on every call. */
  decode(pane: string, req: DecodeRequest): Promise<Decoded>;
  close(pane: string): Promise<void>;
  /** The contexts of a cluster's kubeconfig ("" = kubewing's own; "@1/…" a terminal's). */
  contexts(cluster: string): Promise<ContextList>;
  /** Never connects; empty until a pane opened on the context. Poll while loading. */
  catalog(context: string): Promise<Catalog>;
  /** Names of a type's objects for completion ("" namespace = all), metadata only; poll while loading. Only for connected contexts. */
  objectNames(context: string, resource: string, namespace: string): Promise<ObjectNames>;
  /** ⌘⇧O: recently opened clusters (and gardenctl sessions' targets) and gardens; connects nowhere. */
  clusters(): Promise<ClusterList>;
  /** The Gardener targets gardenctl's patterns make of a text (dashboard URL, API host, shoot--p--s); connects nowhere. */
  matchTarget(text: string): Promise<ClusterEntry[]>;
  /** Makes an entry a cluster to open; a Gardener target is looked up in its garden (may ask to log in). */
  openCluster(e: ClusterEntry): Promise<ClusterOpen>;
  /** Imports clipboard YAML/JSON for this session only, with the usual trust review. */
  importKubeconfig(text: string): Promise<ClusterOpen>;
  /** Removes a cluster from the recent ones. */
  forgetCluster(e: ClusterEntry): Promise<void>;
  /** Stars an entry's line in favorites.yaml (a shoot with its control plane) or edits its favorite: nickname ("" none) and start; throws for a nickname that isn't one word or is taken. */
  saveFavorite(e: ClusterEntry, nickname: string, start: ClusterStart): Promise<void>;
  /** Unstars an entry's line. */
  unfavoriteCluster(e: ClusterEntry): Promise<void>;
  /** A pane's cluster (context: the name it resolved to) as ⌘⇧O lists it, with its favorite's form filled: a starred one's, else the pane's namespace and resource. Writes nothing. */
  paneFavorite(cluster: string, context: string, namespace: string, resource: string): Promise<ClusterEntry>;
  /** ⌥⌘O: the control plane of a shoot a pane shows, or the shoot of a control plane (one ⌘⇧O opened); may ask to log in. */
  otherPlane(cluster: string, namespace: string): Promise<ClusterOpen>;
  /** Where a pane (cluster, namespace) is: the landscape, plane and seed, as far as known; connects nowhere. */
  location(cluster: string, namespace: string): Promise<Location>;
  /** Safety rule for a context name: a pane's resolved one (OpenResult.context), not its cluster. */
  contextRule(context: string): Promise<SafetyRule>;
  /** A pane's rule: by its context name and its cluster's Gardener landscape (which gardenctl's context names don't tell). */
  clusterRule(cluster: string, context: string): Promise<SafetyRule>;
  /** Checks a mutation against the safety policy (Go decides); throws if refused. */
  prepare(kind: ActionKind, pane: string, key: string): Promise<Pending>;
  /** Executes a prepared delete, as the confirmation's options say. */
  delete(token: string, opts: DeleteOptions): Promise<void>;
  /** Changes a pane's marked rows (frames show them); how many are marked now. */
  mark(pane: string, op: MarkOp): Promise<number>;
  /** A pane's marked rows, in display order. */
  marked(pane: string): Promise<MarkedRow[]>;
  /** Checks a mutation on every marked row (one decision, a token each); throws if refused. */
  prepareMarked(kind: ActionKind, pane: string): Promise<Batch>;
  /** A row's labels and annotations (label / annotate dialogs). */
  rowMeta(pane: string, key: string): Promise<RowMeta>;
  /** Executes a prepared label / annotate: sets and removes keys. */
  label(token: string, changes: MetaChanges): Promise<void>;
  annotate(token: string, changes: MetaChanges): Promise<void>;
  /** Executes a prepared scale (the scale subresource's spec.replicas). */
  scale(token: string, replicas: number): Promise<void>;
  /** Executes a prepared restart (kubectl rollout restart: the pod template's restartedAt annotation). */
  restart(token: string): Promise<void>;
  /** Executes a prepared cordon / uncordon (a node's spec.unschedulable). */
  cordon(token: string): Promise<void>;
  uncordon(token: string): Promise<void>;
  /** Starts a prepared drain in the background: a session without input (closing it stops the drain). */
  drainStart(token: string, opts: DrainOptions): Promise<DrainResult>;
  /** Reads a row's object fresh from the server into a new edit session; refused on read-only contexts. */
  editOpen(pane: string, key: string): Promise<EditSession>;
  /** Checks an edit and dry-runs it on the server; writes nothing. */
  editCheck(session: string, yaml: string): Promise<EditPreview>;
  /** Writes a prepared edit (the same patch editCheck dry-ran). */
  editApply(token: string, session: string, yaml: string): Promise<void>;
  editClose(session: string): Promise<void>;
  /** A field of an editor's text decoded for editing (⌘E); stateless. */
  editDecode(req: EditDecodeRequest): Promise<EditDecoded>;
  /** An edited decoded level encoded back into the text above it; throws if it can't be (broken JSON …). */
  editEncode(req: EditEncodeRequest): Promise<string>;
  /** Checks a cluster for an apply pane (a): its context name; refused on read-only contexts. */
  applyOpen(cluster: string): Promise<ApplyOpened>;
  /** Dry-runs every object of an apply pane's text on the server; writes nothing. */
  applyCheck(req: ApplyRequest): Promise<ApplyPreview>;
  /** Checks an apply against the safety rule: a token per object, in the text's order (one decision). */
  prepareApply(req: ApplyRequest): Promise<Batch>;
  /** Writes one object of a prepared apply (server-side apply), by its token; called in order. */
  apply(token: string): Promise<ApplyObject>;
  /** Identity and capabilities of a row (context menu, port-forward defaults). */
  rowInfo(pane: string, key: string): Promise<RowInfo>;
  /** A row's position in the pane's current order (-1 = not shown). */
  rowIndex(pane: string, key: string): Promise<number>;
  /** The jump menu of a row: namespace, direct owners (unchecked), known owned kinds, references, events (read-only, metadata only). */
  relations(pane: string, key: string): Promise<Relations>;
  /** The jump menu's owner chain: each owner checked to exist, walked up (the slow part: looked up apart, filled in when done). */
  relationOwners(pane: string, key: string): Promise<Relation[]>;
  relationshipRoot(pane: string, key: string): Promise<RelationshipNode>;
  rbac(pane: string, root: RelationshipIdentity, namespace: string, request: string): Promise<RBACReport>;
  accessTarget(pane: string, key: string): Promise<AccessTarget>;
  checkAccess(pane: string, check: AccessCheck, identity: AccessIdentity, request: string): Promise<AccessResult>;
  accessServiceAccounts(pane: string, namespace: string, request: string): Promise<{ names: string[]; more?: boolean }>;
  relationshipRefresh(pane: string, ref: RelationshipIdentity, request: string): Promise<RelationshipNode>;
  relationshipBranch(pane: string, group: RelationshipGroup, cursor: string, request: string): Promise<RelationshipPage>;
  cancelRelationship(request: string): Promise<void>;
  /** The reference values in an object's YAML (as shown), to mark and ⌘-click. */
  fieldRefs(pane: string, text: string): Promise<FieldMark[]>;
  /** Which field manager owns the fields on each line of text (the row's YAML as shown or typed); text that doesn't parse is an error. */
  blame(pane: string, key: string, text: string): Promise<BlameResult>;
  managerRelations(pane: string, key: string, managers: string[]): Promise<Relations>;
  /** The jump menu's field section: what the field at line (0-based) of text refers to, looked up. */
  fieldRelations(pane: string, text: string, line: number): Promise<Relation[]>;
  /** Where v goes: the events about the row's object (read-only; refused for an event). */
  eventsTarget(pane: string, key: string): Promise<JumpTarget>;
  /** The rollout history of a row's workload (its revisions); rejects when nothing rolls it out. */
  rolloutTarget(pane: string, key: string): Promise<JumpTarget>;
  /** Every resource type with objects owned by the row (lists all types: explicit only). */
  ownedScan(pane: string, key: string): Promise<OwnedScan>;
  /** The observability UIs of the row's shoot or the pane's (may connect to the garden: asked for on request). */
  observabilityLinks(pane: string, key: string): Promise<ObservabilityLinks>;
  /** kubectl describe output for a row (read-only; no token); diffed against the previous look. */
  describe(pane: string, key: string): Promise<DescribeResult>;
  /** Starts a prepared exec; container "" = the pod's default. */
  execStart(token: string, container: string, cols: number, rows: number): Promise<ExecResult>;
  /** Starts a prepared debug: a new ephemeral container, attached once it runs. */
  debugStart(token: string, opts: DebugOptions, cols: number, rows: number): Promise<DebugResult>;
  /** Images of recently started debug containers, newest first (history.yaml). */
  debugImages(): Promise<string[]>;
  /** The tab side bar's width as last dragged (history.yaml); 0 = the default. */
  tabsWidth(): Promise<number>;
  /** Remembers the tab side bar's width (0: the default again). */
  setTabsWidth(w: number): Promise<void>;
  /** Forgets one; returns what's left. */
  removeDebugImage(image: string): Promise<string[]>;
  /** key=value pairs recently set by the label (or annotate) dialog, newest first (history.yaml). */
  metaHistory(kind: "label" | "annotate"): Promise<string[]>;
  /** Forgets one; returns what's left. */
  removeMetaHistory(kind: "label" | "annotate", pair: string): Promise<string[]>;
  /** The ops pod dialog's initial values. */
  opsPodDefaults(): Promise<OpsPodDefaults>;
  /** A context's nodes ("" = current), from the shared nodes watch; poll while loading. */
  nodes(cluster: string): Promise<NodeList>;
  /** The node a row stands for (a node, a pod's node), to prefill the ops pod dialog. */
  opsPodTarget(pane: string, key: string): Promise<{ node?: string }>;
  /** A context's persistent volumes, from the shared persistentvolumes watch; poll while loading. */
  persistentVolumes(cluster: string): Promise<PVList>;
  /** The pod an ops pod with these options would be, as YAML (creates nothing). */
  opsPodManifest(cluster: string, node: string, opts: OpsPodOptions): Promise<string>;
  /** Runs the start's checks (image, namespace, PV, edited YAML) without creating anything; throws what's wrong. */
  checkOpsPod(cluster: string, node: string, opts: OpsPodOptions): Promise<void>;
  /** Checks an ops pod on a node against the safety policy; throws if refused (unknown node, read-only). */
  prepareOpsPod(cluster: string, node: string): Promise<Pending>;
  /** Starts a prepared ops pod: created, shell once it runs, deleted when the session ends. */
  opsPodStart(token: string, opts: OpsPodOptions, cols: number, rows: number): Promise<OpsPodResult>;
  /** Checks a local terminal on a cluster against the safety policy (it holds the context's credentials); throws if refused. */
  prepareTerminal(cluster: string, namespace: string): Promise<Pending>;
  /** Starts a prepared local terminal: the login shell with a kubeconfig of its own on the cluster and namespace. */
  terminalStart(token: string, cols: number, rows: number): Promise<TerminalResult>;
  sessionInput(id: string, data: string): Promise<void>;
  sessionResize(id: string, cols: number, rows: number): Promise<void>;
  sessionClose(id: string): Promise<void>;
  /** Forwards 127.0.0.1 ports to a row's pod, or a service's pod by service port ("8080:80", "80" = random local port). */
  portForwardStart(pane: string, key: string, ports: string[]): Promise<PortForward>;
  portForwards(): Promise<PortForward[]>;
  portForwardStop(id: string): Promise<void>;
  /** Re-establishes a port-forward now: a lost one without waiting for the next attempt, an active one anew. */
  portForwardRetry(id: string): Promise<void>;
  /** What a log tail would follow (scope: the row's pods, the whole pods pane, the marked rows'): its containers. */
  logsTargets(pane: string, key: string, scope: LogsScope): Promise<LogsTargets>;
  /** Starts a log tail: the row's pods, every pod the (pods) pane shows, or the marked rows' pods together. */
  logsStart(pane: string, key: string, scope: LogsScope, opts: LogsOptions): Promise<LogsResult>;
  /** Pause/resume incoming logs, preserving the session and its history. */
  logsFollow(id: string, follow: boolean): Promise<void>;
  /** The containers a log session follows; empty = all, those of pods that come later too. */
  logsContainers(id: string, containers: string[]): Promise<void>;
  /** Puts text on the system clipboard. */
  copyText(text: string): Promise<void>;
  /** The system clipboard's text. */
  pasteText(): Promise<string>;
  config(): Promise<Config>;
  reloadConfig(): Promise<Config>;
  /** A config file for the editor (rejects without a config directory). */
  configFile(file: EditableFile): Promise<ConfigFile>;
  /** What the file would bring with this text: its problems, keybindings.yaml's entries. */
  checkConfig(file: EditableFile, text: string): Promise<ConfigCheck>;
  /** Writes the file and reloads the config (as ⌘⇧,); resolves to it, problems included. */
  saveConfig(file: EditableFile, text: string): Promise<Config>;
  /** Drops the connection to a cluster ("" = current) and restarts its watches; resolves to how many restarted. */
  reconnect(cluster: string): Promise<ReconnectResult>;
  /** Traffic on an existing shared API client; null when unavailable. Does not connect. */
  connectionStats(cluster: string): Promise<ConnectionStats | null>;
  /** Lists a listing pane's source again (refused for live panes). */
  refresh(pane: string): Promise<void>;
  /** The types the last listing of a pane couldn't list. */
  skipped(pane: string): Promise<SkippedType[]>;
  /** Installs the native menu's command menus (macOS app; a no-op headless). */
  setMenu(menus: AppMenu[]): Promise<void>;
  updateStatus(): Promise<UpdateStatus>;
  checkUpdate(): Promise<UpdateStatus>;
  skipUpdate(version: string): Promise<UpdateStatus>;
  /** Claims the dialog's one opening by itself for version: true for the first window asking. */
  announceUpdate(version: string): Promise<boolean>;
  installUpdate(): Promise<void>;
  /** Opens an http(s) link in the default browser, never in the app's webview. */
  openURL(url: string): Promise<void>;
  /** Opens a window of its own (a pane detached into it) at bounds; resolves with its name once it listens. */
  openWindow(bounds: ScreenRect): Promise<string>;
  /** This window's frontend listens: what was sent to it meanwhile comes now. */
  windowReady(): Promise<void>;
  /** Closes a window and its panes; false if it is the only window remaining. */
  closeWindow(name: string): Promise<boolean>;
  /** The open windows, most recently in front first. */
  windows(): Promise<WindowInfo[]>;
  /** The mouse and the window under it, from the OS (macOS app); rejects in the browser (no native windows). */
  pointer(): Promise<PointerInfo>;
  /** Hands streams (server panes, sessions) to another window; per stream the seq of the last event sent here. */
  reassign(ids: string[], to: string): Promise<Record<string, number>>;
  /** A message to another window's frontend (WindowMessage there). */
  sendWindow(to: string, kind: string, data: unknown): Promise<void>;
  onWindow(cb: (m: WindowMessage) => void): () => void;
  onFrame(cb: (p: FramePayload) => void): () => void;
  onConfig(cb: (c: Config) => void): () => void;
  /** A type's column settings changed (any client): all types' settings. */
  onColumns(cb: (c: Record<string, TypeView>) => void): () => void;
  onSession(cb: (p: SessionPayload) => void): () => void;
  onLogs(cb: (p: LogsPayload) => void): () => void;
  onPortForwards(cb: (l: PortForward[]) => void): () => void;
  /** A native menu item was chosen: its command id. */
  onCommand(cb: (command: string) => void): () => void;
  /** kubewing was launched again from a terminal: open a tab on its kubeconfig. */
  onLaunch(cb: (l: Launch) => void): () => void;
  onUpdate(cb: (s: UpdateStatus) => void): () => void;
  /** A connected cluster's credential plugin needs a gcloud login (sent to one window). */
  onGCloudLogin(cb: (o: GCloudLoginOffer) => void): () => void;
}

/** TCP stream totals and decompressed response bodies, since this context's API client was created. */
export interface ConnectionStats {
  server: string;
  startedAt: string;
  receivedBytes: number;
  receivedUncompressedBytes: number;
  sentBytes: number;
  lastReceivedAt?: string;
}

/** Direct relationships, fetched on expansion; never a recursive watch. */
export interface RelationshipIdentity {
  resource: string;
  apiVersion: string;
  kind: string;
  namespace?: string;
  name: string;
  uid?: string;
}
export interface RelationshipReference {
  object: RelationshipIdentity;
  reasons: string[];
  line?: number;
}
export interface RelationshipGroup {
  id: string;
  label: string;
  reason: string;
  references?: RelationshipReference[];
  target?: JumpTarget;
  kind?: string;
  apiVersion?: string;
  scan?: RelationshipIdentity;
}
export interface RelationshipNode {
  object: RelationshipIdentity;
  groups: RelationshipGroup[];
  status?: string;
  tone?: string;
  error?: string;
  reasons?: string[];
  line?: number;
  recorded?: boolean;
  fetchedAt: string;
}
export interface RelationshipPage {
  /** Frontend cache: API pages already fetched, to bound refresh work. */
  loadedPages?: number;
  items: RelationshipNode[];
  groups?: RelationshipGroup[];
  next?: string;
  note?: string;
  fetchedAt: string;
}

/** Rules retain wildcards, subresources and name restrictions verbatim. */
export interface AccessTarget {
  root: RelationshipNode;
  namespaced: boolean;
}
export interface AccessCheck {
  group: string;
  version: string;
  resource: string;
  subresource: string;
  namespace: string;
  name: string;
  verb: string;
}
export type AccessIdentity = { kind: "self" } | { kind: "serviceAccount"; namespace: string; name: string } | { kind: "user"; user: string; groups?: string[] };
export interface AccessResult {
  check: AccessCheck;
  identity: AccessIdentity;
  allowed: boolean;
  denied: boolean;
  reason?: string;
  evaluationError?: string;
  checkedAt: string;
}

export interface RBACRule {
  verbs: string[];
  apiGroups?: string[];
  resources?: string[];
  resourceNames?: string[];
  nonResourceURLs?: string[];
}
export interface RBACSubject {
  kind: string;
  apiGroup?: string;
  name: string;
  namespace?: string;
}
export interface RBACGrant {
  binding: RelationshipIdentity;
  role: RelationshipIdentity;
  subjects: RBACSubject[];
  rules: RBACRule[] | null;
  aggregated?: boolean;
  error?: string;
}
export interface RBACReport {
  root: RelationshipIdentity;
  /** A pod's configured account, regardless of token mounts or app credentials. */
  serviceAccount?: RelationshipIdentity;
  namespace?: string;
  rules: RBACRule[];
  aggregated?: boolean;
  grants: RBACGrant[];
  issues: string[];
  fetchedAt: string;
}
