import type { Config, FramePayload, LogsPayload, PortForward, SessionPayload, Transport, TypeView, UpdateStatus, WindowMessage } from "./types";
import { withKubeconfigTrust } from "./trust";
import { withGCloudLogin, type GCloudLoginOffer } from "./gcloud";

/** WebSocket transport to the headless Go backend (tests, browser dev). */
export function wsTransport(url: string): Transport {
  let nextId = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const frameListeners = new Set<(p: FramePayload) => void>();
  const configListeners = new Set<(c: Config) => void>();
  const columnsListeners = new Set<(c: Record<string, TypeView>) => void>();
  const sessionListeners = new Set<(p: SessionPayload) => void>();
  const logsListeners = new Set<(p: LogsPayload) => void>();
  const forwardListeners = new Set<(l: PortForward[]) => void>();
  const updateListeners = new Set<(s: UpdateStatus) => void>();
  const windowListeners = new Set<(m: WindowMessage) => void>();
  const gcloudListeners = new Set<(o: GCloudLoginOffer) => void>();
  let ws: WebSocket;
  const ready = new Promise<void>((resolve, reject) => {
    ws = new WebSocket(url);
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error(`websocket ${url} failed`));
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data as string);
      if (msg.event === "kw:frame") {
        frameListeners.forEach((cb) => cb(msg.data));
        return;
      }
      if (msg.event === "kw:config") {
        configListeners.forEach((cb) => cb(msg.data));
        return;
      }
      if (msg.event === "kw:columns") {
        columnsListeners.forEach((cb) => cb(msg.data));
        return;
      }
      if (msg.event === "kw:session") {
        sessionListeners.forEach((cb) => cb(msg.data));
        return;
      }
      if (msg.event === "kw:logs") {
        logsListeners.forEach((cb) => cb(msg.data));
        return;
      }
      if (msg.event === "kw:portforwards") {
        forwardListeners.forEach((cb) => cb(msg.data));
        return;
      }
      if (msg.event === "kw:update") {
        updateListeners.forEach((cb) => cb(msg.data));
        return;
      }
      if (msg.event === "kw:gcloudlogin") {
        gcloudListeners.forEach((cb) => cb(msg.data));
        return;
      }
      if (msg.event === "kw:window") {
        windowListeners.forEach((cb) => cb(msg.data));
        return;
      }
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
    };
  });
  const call = withGCloudLogin(withKubeconfigTrust(async <T>(method: string, ...args: unknown[]): Promise<T> => {
    await ready;
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      ws.send(JSON.stringify({ id, method, args }));
    });
  }));
  return {
    open: (y) => call("Open", y),
    update: (p, y) => call("Update", p, y),
    preview: (p, d) => call("Preview", p, d),
    fieldKeys: (p, path) => call("FieldKeys", p, path),
    labels: (p, key, others) => call("Labels", p, key, others),
    columnChoices: (p) => call("ColumnChoices", p),
    columnConfigs: () => call("ColumnConfigs"),
    saveColumns: (t, e) => call("SaveColumns", t, e),
    nodeExporterCatalog: (p) => call("NodeExporterCatalog", p),
    setTypeColumns: (t, c) => call("SetTypeColumns", t, c),
    setTypeMetrics: (t, g, c, a) => call("SetTypeMetrics", t, g, c, a),
    setTypeChanges: (t, on) => call("SetTypeChanges", t, on),
    setTypeChangesPlace: (t, a) => call("SetTypeChangesPlace", t, a),
    setColumnWidths: (t, w) => call("SetColumnWidths", t, w),
    setTypeMatch: (t, a) => call("SetTypeMatch", t, a),
    setColumnTitles: (t, n) => call("SetColumnTitles", t, n),
    setViewport: (p, o, l) => call("SetViewport", p, o, l),
    resync: (p) => call("Resync", p),
    object: (p, k, to) => (to ? call("ObjectAt", p, k, to) : call("Object", p, k)),
    objectPair: (p, k, a) => call("ObjectPair", p, k, a),
    setRecording: (p, on) => call("SetRecording", p, on),
    setTime: (p, at) => call("SetTime", p, at),
    setTimeAbout: (p, at, k) => call("SetTimeAbout", p, at, k),
    discardRecording: (p) => call("DiscardRecording", p),
    changeLog: (p, r) => call("ChangeLog", p, r),
    paneWindow: (p) => call("PaneWindow", p),
    step: (p, d) => call("Step", p, d),
    stepRow: (p, k, d) => call("StepRow", p, k, d),
    timeline: (p) => call("Timeline", p),
    rowChanges: (p, k) => call("RowChanges", p, k),
    fieldHistory: (p, k, to, line, which) => call("FieldHistory", p, k, to, line, which),
    decode: (p, r) => call("Decode", p, r),
    close: (p) => call("Close", p),
    contexts: (c) => call("Contexts", c),
    catalog: (c) => call("Catalog", c),
    objectNames: (c, r, n) => call("ObjectNames", c, r, n),
    clusters: () => call("Clusters"),
    matchTarget: (t) => call("MatchTarget", t),
    openCluster: (e) => call("OpenCluster", e),
    importKubeconfig: (t) => call("ImportKubeconfig", t),
    forgetCluster: (e) => call("ForgetCluster", e),
    saveFavorite: (e, n, st) => call("SaveFavorite", e, n, st),
    unfavoriteCluster: (e) => call("UnfavoriteCluster", e),
    paneFavorite: (c, ctx, ns, r) => call("PaneFavorite", c, ctx, ns, r),
    otherPlane: (c, ns) => call("OtherPlane", c, ns),
    location: (c, ns) => call("Location", c, ns),
    contextRule: (c) => call("ContextRule", c),
    clusterRule: (c, ctx) => call("ClusterRule", c, ctx),
    prepare: (k, p, key) => call("Prepare", k, p, key),
    delete: (t, o) => call("Delete", t, o),
    mark: (p, op) => call("Mark", p, op),
    marked: (p) => call("Marked", p),
    prepareMarked: (k, p) => call("PrepareMarked", k, p),
    rowMeta: (p, k) => call("RowMeta", p, k),
    label: (t, c) => call("Label", t, c),
    annotate: (t, c) => call("Annotate", t, c),
    scale: (t, n) => call("Scale", t, n),
    restart: (t) => call("Restart", t),
    cordon: (t) => call("Cordon", t),
    uncordon: (t) => call("Uncordon", t),
    drainStart: (t, o) => call("DrainStart", t, o),
    editOpen: (p, k) => call("EditOpen", p, k),
    editCheck: (s, y) => call("EditCheck", s, y),
    editApply: (t, s, y) => call("EditApply", t, s, y),
    editClose: (s) => call("EditClose", s),
    editDecode: (r) => call("EditDecode", r),
    editEncode: (r) => call("EditEncode", r),
    applyOpen: (c) => call("ApplyOpen", c),
    applyCheck: (r) => call("ApplyCheck", r),
    prepareApply: (r) => call("PrepareApply", r),
    apply: (t) => call("Apply", t),
    rowInfo: (p, k) => call("RowInfo", p, k),
    rowIndex: (p, k) => call("RowIndex", p, k),
    relations: (p, k) => call("Relations", p, k),
    relationOwners: (p, k) => call("RelationOwners", p, k),
    relationshipRoot: (p, k) => call("RelationshipRoot", p, k),
    rbac: (p, r, ns, id) => call("RBAC", p, r, ns, id),
    accessTarget: (p, k) => call("AccessTarget", p, k),
    checkAccess: (p, c, who, id) => call("CheckAccess", p, c, who, id),
    accessServiceAccounts: (p, ns, id) => call("AccessServiceAccounts", p, ns, id),
    relationshipRefresh: (p, r, id) => call("RelationshipRefresh", p, r, id),
    relationshipBranch: (p, g, c, id) => call("RelationshipBranch", p, g, c, id),
    cancelRelationship: (id) => call("CancelRelationship", id),
    fieldRefs: (p, t) => call("FieldRefs", p, t),
    blame: (p, k, t) => call("Blame", p, k, t),
    managerRelations: (p, k, m) => call("ManagerRelations", p, k, m),
    fieldRelations: (p, t, l) => call("FieldRelations", p, t, l),
    ownedScan: (p, k) => call("OwnedScan", p, k),
    observabilityLinks: (p, k) => call("ObservabilityLinks", p, k),
    eventsTarget: (p, k) => call("EventsTarget", p, k),
    rolloutTarget: (p, k) => call("RolloutTarget", p, k),
    describe: (p, k) => call("Describe", p, k),
    execStart: (t, c, cols, rows) => call("ExecStart", t, c, cols, rows),
    debugStart: (t, o, cols, rows) => call("DebugStart", t, o, cols, rows),
    debugImages: () => call("DebugImages"),
    tabsWidth: () => call("TabsWidth"),
    setTabsWidth: (w) => call("SetTabsWidth", w),
    removeDebugImage: (i) => call("RemoveDebugImage", i),
    metaHistory: (k) => call("MetaHistory", k),
    removeMetaHistory: (k, p) => call("RemoveMetaHistory", k, p),
    nodes: (c) => call("Nodes", c),
    opsPodDefaults: () => call("OpsPodDefaults"),
    persistentVolumes: (c) => call("PersistentVolumes", c),
    opsPodManifest: (c, n, o) => call("OpsPodManifest", c, n, o),
    checkOpsPod: (c, n, o) => call("CheckOpsPod", c, n, o),
    opsPodTarget: (p, k) => call("OpsPodTarget", p, k),
    prepareOpsPod: (c, n) => call("PrepareOpsPod", c, n),
    opsPodStart: (t, o, cols, rows) => call("OpsPodStart", t, o, cols, rows),
    prepareTerminal: (c, ns) => call("PrepareTerminal", c, ns),
    terminalStart: (t, cols, rows) => call("TerminalStart", t, cols, rows),
    sessionInput: (id, d) => call("SessionInput", id, d),
    sessionResize: (id, c, r) => call("SessionResize", id, c, r),
    sessionClose: (id) => call("SessionClose", id),
    portForwardStart: (p, k, ports) => call("PortForwardStart", p, k, ports),
    portForwards: () => call("PortForwards"),
    portForwardStop: (id) => call("PortForwardStop", id),
    portForwardRetry: (id) => call("PortForwardRetry", id),
    logsTargets: (p, k, scope) => call("LogsTargets", p, k, scope),
    logsStart: (p, k, scope, o) => call("LogsStart", p, k, scope, o),
    logsFollow: (id, follow) => call("LogsFollow", id, follow),
    logsContainers: (id, containers) => call("LogsContainers", id, containers),
    // browser/test build: the page's clipboard
    copyText: (t) => navigator.clipboard.writeText(t),
    pasteText: () => navigator.clipboard.readText(),
    config: () => call("Config"),
    reloadConfig: () => call("ReloadConfig"),
    configFile: (f) => call("ConfigFile", f),
    checkConfig: (f, t) => call("CheckConfig", f, t),
    saveConfig: (f, t) => call("SaveConfig", f, t),
    reconnect: (c) => call("Reconnect", c),
    connectionStats: (c) => call("ConnectionStats", c),
    refresh: (p) => call("Refresh", p),
    skipped: (p) => call("Skipped", p),
    setMenu: (m) => call("SetMenu", m),
    updateStatus: () => call("UpdateStatus"),
    checkUpdate: () => call("CheckUpdate"),
    skipUpdate: (v) => call("SkipUpdate", v),
    announceUpdate: (v) => call("AnnounceUpdate", v),
    installUpdate: () => call("InstallUpdate"),
    // browser/test build: the page opens links in a new tab itself (Go has no browser to hand them to)
    openURL: async (u) => void window.open(u, "_blank", "noopener"),
    // a browser window (a popup in tests) is the window: the page opens it, Go waits for it to connect
    openWindow: async (b) => {
      const name = await call<string>("OpenWindow", b);
      const url = new URL(location.href);
      url.searchParams.set("window", name);
      window.open(url.toString(), name, b.w > 0 ? `popup,left=${b.x},top=${b.y},width=${b.w},height=${b.h}` : "popup");
      await call("AwaitWindow", name);
      return name;
    },
    windowReady: () => call("WindowReady"),
    // the browser window closes itself (Go has no window to close headless)
    closeWindow: async (n) => {
      const closed = await call<boolean>("CloseWindow", n);
      if (closed && n === (new URLSearchParams(location.search).get("window") || "main")) window.close();
      return closed;
    },
    windows: () => call("Windows"),
    pointer: () => call("Pointer"),
    reassign: (ids, to) => call("Reassign", ids, to),
    sendWindow: (to, kind, data) => call("SendWindow", to, kind, data),
    onWindow: (cb) => {
      windowListeners.add(cb);
      return () => windowListeners.delete(cb);
    },
    onFrame: (cb) => {
      frameListeners.add(cb);
      return () => frameListeners.delete(cb);
    },
    onConfig: (cb) => {
      configListeners.add(cb);
      return () => configListeners.delete(cb);
    },
    onColumns: (cb) => {
      columnsListeners.add(cb);
      return () => columnsListeners.delete(cb);
    },
    onSession: (cb) => {
      sessionListeners.add(cb);
      return () => sessionListeners.delete(cb);
    },
    onLogs: (cb) => {
      logsListeners.add(cb);
      return () => logsListeners.delete(cb);
    },
    onPortForwards: (cb) => {
      forwardListeners.add(cb);
      return () => forwardListeners.delete(cb);
    },
    onUpdate: (cb) => {
      updateListeners.add(cb);
      return () => updateListeners.delete(cb);
    },
    onGCloudLogin: (cb) => {
      gcloudListeners.add(cb);
      return () => gcloudListeners.delete(cb);
    },
    // no native menu in the browser, and no second launch to hand over
    onCommand: () => () => {},
    onLaunch: () => () => {},
  };
}
