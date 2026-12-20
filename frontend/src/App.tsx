import { ConfigErrors } from "./components/ConfigErrors";
import { KubeconfigTrust } from "./components/KubeconfigTrust";
import { GCloudLogin } from "./components/GCloudLogin";
import { ConfigEditor } from "./components/ConfigEditor";
import { Confirm, ConfirmCloseGroup, ConfirmClosePane, ConfirmCloseTab } from "./components/Confirm";
import { ContainerPicker } from "./components/ContainerPicker";
import { CellPicker } from "./components/CellPicker";
import { ContextMenu } from "./components/ContextMenu";
import { JumpMenu } from "./components/JumpMenu";
import { HistoryList } from "./components/HistoryNav";
import { FieldList } from "./components/Travel";
import { ConnectionDetail } from "./components/ConnectionDetail";
import { ErrorDetail } from "./components/ErrorDetail";
import { DebugDialog } from "./components/Debug";
import { MetaDialog } from "./components/Meta";
import { DrainDialog } from "./components/Drain";
import { ColumnsDialog } from "./components/Columns";
import { OpsPodDialog } from "./components/OpsPod";
import { LogsDialog } from "./logs/LogsDialog";
import { PortForwardDialog, PortForwardList } from "./components/PortForward";
import { Dock } from "./components/Dock";
import { DragPreview } from "./components/PaneDrag";
import { Help } from "./components/Help";
import { OpenSource } from "./components/OpenSource";
import { Palette } from "./palette/Palette";
import { ClusterPicker } from "./components/ClusterPicker";
import { TabSwitcher } from "./components/TabSwitcher";
import { TabMenu } from "./components/TabMenu";
import { SideBar, TopBar } from "./components/TabBar";
import { TabDragPreview } from "./components/TabDrag";
import { UpdateDialog } from "./update/UpdateDialog";
import { useKeys } from "./keys/useKeys";
import { loadLocation, locationKey, useLocations } from "./store/location";
import { locationNamespace } from "./components/location";
import { bridge, useUI } from "./store/store";
import { useTabsPosition } from "./store/tabbar";
import { useEffect } from "react";

export function App() {
  const empty = useUI((s) => s.tabs.length === 0);
  // a detached window waits for its pane (or is closing, its last one gone)
  return <>{empty ? <div className="h-full bg-bg" style={{ ["--wails-draggable" as string]: "drag" }} /> : <Window />}<KubeconfigTrust /><GCloudLogin /></>;
}

function Window() {
  useKeys();
  const tabs = useUI((s) => s.tabs);
  const active = useUI((s) => s.activeTab);
  const panes = useUI((s) => s.panes);
  const locations = useLocations();
  const position = useTabsPosition();
  // every tab's focused pane: its plane's mark in the tab (a tab in the background renders no pane to fetch it)
  const focusedPanes = tabs.map((t) => panes[t.focused]).filter((p) => p !== undefined);
  const wanted = focusedPanes.map((p) => locationKey(p.spec.context, locationNamespace(p))).join("\n");
  useEffect(() => {
    for (const p of focusedPanes) loadLocation(p.spec.context, locationNamespace(p), (c, ns) => bridge().location(c, ns));
  }, [wanted, locations]);
  const tab = tabs[active]!;
  const main = (
    <main className="relative min-h-0 flex-1 p-px">
      {/* every tab stays mounted (hidden when inactive): dockview and the grids keep their state;
          the macOS window edge hides the top 2px: without a bar above, the panes start below them */}
      {tabs.map((t) => (
        <div key={t.id} data-tab-area={t.id} className={`absolute inset-px ${position === "left" ? "top-0.5" : ""}`} hidden={t.id !== tab.id}>
          <Dock tabId={t.id} active={t.id === tab.id} />
        </div>
      ))}
    </main>
  );
  return (
    <div className={`relative flex h-full ${position === "left" ? "flex-row" : "flex-col"}`}>
      {position === "left" ? (
        <>
          <SideBar />
          <div className="relative flex min-w-0 flex-1 flex-col">
            <ConfigErrors />
            {main}
          </div>
        </>
      ) : (
        <>
          <TopBar />
          <ConfigErrors />
          {main}
        </>
      )}
      <FieldList />
      <OpenSource />
      <Palette />
      <ClusterPicker />
      <Confirm />
      <ConfirmCloseTab />
      <ConfirmCloseGroup />
      <ConfirmClosePane />
      <PortForwardDialog />
      <PortForwardList />
      <ContextMenu />
      <TabMenu />
      <JumpMenu />
      <HistoryList />
      <ErrorDetail />
      <ConnectionDetail />
      <ContainerPicker />
      <CellPicker />
      <DebugDialog />
      <MetaDialog />
      <DrainDialog />
      <OpsPodDialog />
      <LogsDialog />
      <ColumnsDialog />
      <TabSwitcher />
      <Help />
      <UpdateDialog />
      <ConfigEditor />
      <DragPreview />
      <TabDragPreview />
    </div>
  );
}
