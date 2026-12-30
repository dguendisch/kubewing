import { useRef } from "react";
import { applySlot } from "../commands";
import { Editor } from "../editor/Editor";
import { refocusEditor } from "../editor/focus";
import { Viewer, type ViewState } from "../editor/Viewer";
import { prettyKey } from "../keys/keymap";
import { setUI } from "../store/store";
import * as S from "../store/state";
import type { ApplyObject, ApplyPreview } from "../transport/types";
import { addDocuments } from "./applyText";
import { StatusError, StatusLineMessages } from "./ErrorDetail";
import { DiffNav } from "./ObjectPane";
import { useKey } from "./Travel";

/**
 * An apply pane (a): YAML pasted, typed or read from files (open files…, or
 * dropped on it), applied to the pane's cluster as kubectl apply
 * --server-side does. ⌘S dry-runs it into a preview of what each object
 * would do, ⏎ there applies them; Esc goes back, and closes the pane.
 */
export function ApplyPane({ pane, focused }: { pane: S.PaneState; focused: boolean }) {
  const a = pane.apply!;
  const preview = a.preview;
  // the editor's cursor, scroll and folds, back from the preview
  const view = useRef<ViewState>({});
  const files = useRef<HTMLInputElement>(null);
  const forceKey = useKey("apply.force");
  const focus = () => setUI((s) => S.focusPane(s, pane.id));
  const read = async (list: FileList) => {
    const texts = await Promise.all([...list].map((f) => f.text()));
    setUI((x) => S.setApply(x, pane.id, (d) => (d.preview ? d : { ...d, yaml: addDocuments(d.yaml, texts), discarding: false })));
    refocusEditor();
  };
  const isFiles = (e: React.DragEvent) => e.dataTransfer.types.includes("Files");
  const conflicts = !!preview?.objects.some((o) => o.conflict);
  const hints = preview
    ? ["⏎ / ⌘⏎: apply", "j/k: changes", (conflicts || a.force) && forceKey ? `${prettyKey(forceKey)}: ${a.force ? "no force" : "force"}` : "", "w: wrap", "esc: back to editing"].filter(Boolean).join(" · ")
    : "⌘S / ⌘⏎: preview · esc: close";
  const state = preview ? "preview (server dry run: now → after the apply)" : !a.yaml.trim() ? "paste or type YAML (objects separated by ---), or open files (or drop them here)" : a.yaml !== a.applied ? "not applied yet" : "applied";
  const btn = "rounded border border-border px-1.5 leading-tight text-fg hover:border-accent";
  return (
    // files dropped anywhere on it: read into the text (not Monaco's own drop: their path as text)
    <div
      role="region"
      aria-label="apply YAML"
      className="flex min-h-0 flex-1 flex-col"
      onDragOverCapture={(e) => {
        if (!isFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = preview ? "none" : "copy";
      }}
      onDropCapture={(e) => {
        if (!isFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        if (!preview && e.dataTransfer.files.length) void read(e.dataTransfer.files);
      }}
    >
      <div className="flex items-center gap-3 whitespace-nowrap border-b border-border px-2 py-0.5 text-fg-muted">
        <span className="min-w-0 truncate">{state}</span>
        {preview ? <Summary preview={preview} /> : null}
        {preview && a.force ? (
          <span aria-label="force" className="shrink-0 text-changed" title="fields other field managers own are taken over, not refused as conflicts">
            force
          </span>
        ) : null}
        {preview ? (
          <DiffNav paneId={pane.id} slot={applySlot(pane.id)} />
        ) : (
          <button type="button" className={btn} title="read YAML files into the text (after what's there)" onMouseDown={(e) => e.preventDefault()} onClick={() => files.current?.click()}>
            open files…
          </button>
        )}
        <input
          ref={files}
          type="file"
          multiple
          aria-label="open files"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) void read(e.target.files);
            e.target.value = "";
          }}
        />
        <span className="ml-auto min-w-0 truncate" title={hints}>
          {hints}
        </span>
      </div>
      {preview ? <Objects paneId={pane.id} objects={preview.objects} /> : null}
      <div className="relative min-h-0 flex-1">
        {preview ? (
          <Viewer key="apply-preview" label="apply preview" original={preview.prevNorm} value={preview.curNorm} slot={applySlot(pane.id)} autoFocus={focused} onFocus={focus} />
        ) : (
          // remounted coming back from the preview: with the text as it is, the cursor where it was
          <Editor
            key="apply-edit"
            label="apply YAML"
            initial={a.yaml}
            value={a.yaml}
            viewState={view.current}
            autoFocus={focused}
            onFocus={focus}
            onChange={(yaml) => setUI((x) => S.setApply(x, pane.id, (d) => ({ ...d, yaml, discarding: false })))}
          />
        )}
      </div>
      {a.discarding ? (
        <div role="status" className="border-t border-border px-2 py-1 text-changed">
          not applied: esc again discards it
        </div>
      ) : a.error ? (
        <div role="alert" className="flex max-h-[30%] items-start gap-3 border-t border-border px-2 py-1 text-deleted">
          <div className="min-w-0 flex-1 self-stretch overflow-auto whitespace-pre-wrap break-words select-text">{a.error}</div>
          <StatusError paneId={pane.id} which="apply" text={a.error} summary="details" />
        </div>
      ) : null}
      {pane.flash || pane.errors ? (
        <footer role="status" aria-label="apply status" className="border-t border-border bg-bg-elev px-2 py-0.5">
          <StatusLineMessages pane={pane} />
        </footer>
      ) : null}
    </div>
  );
}

const verbs = { create: "to create", configure: "to configure", unchanged: "unchanged" } as const;

/** What the apply would do, counted: "2 to create · 1 to configure · 1 fails". */
function Summary({ preview }: { preview: ApplyPreview }) {
  const count = (f: (o: ApplyObject) => boolean) => preview.objects.filter(f).length;
  const parts = (Object.keys(verbs) as (keyof typeof verbs)[]).flatMap((op) => {
    const n = count((o) => o.op === op);
    return n ? [`${n} ${verbs[op]}`] : [];
  });
  const failing = count((o) => !!o.error);
  return (
    <span aria-label="apply summary" className="shrink-0 text-fg">
      {[...parts, failing ? `${failing} ${failing === 1 ? "fails" : "fail"}` : ""].filter(Boolean).join(" · ")}
    </span>
  );
}

const tone = (o: ApplyObject) => (o.error ? "text-deleted" : o.op === "create" ? "text-added" : o.op === "configure" ? "text-changed" : "text-fg-muted");

/**
 * Each object of the preview, in the text's order: what it does and where it
 * starts, or why it fails: the error's first line (below the object's name if
 * there's no room beside it), a click shows all of it to read and copy.
 */
function Objects({ paneId, objects }: { paneId: string; objects: ApplyObject[] }) {
  return (
    <ul aria-label="objects" className="max-h-[30%] shrink-0 overflow-auto border-b border-border px-2 py-0.5 select-text">
      {objects.map((o, i) => (
        <li key={i} className={`flex gap-x-2 whitespace-nowrap ${o.error ? "flex-wrap" : ""}`}>
          <span className={`w-20 shrink-0 ${tone(o)}`}>{o.error ? (o.conflict ? "conflict" : "fails") : o.op}</span>
          <span className="shrink-0 text-fg-muted">{o.kind}</span>
          <span className="shrink-0 text-fg">
            {o.namespace ? `${o.namespace}/` : ""}
            {o.name}
          </span>
          <span className="shrink-0 text-fg-muted">line {o.line}</span>
          {o.error ? (
            <StatusError paneId={paneId} which="apply" entryKey={String(i)} text={o.error} className="flex-[1_1_20rem] whitespace-normal" />
          ) : null}
        </li>
      ))}
    </ul>
  );
}
