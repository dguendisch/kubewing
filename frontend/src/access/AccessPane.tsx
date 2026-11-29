import { useEffect, useRef, useState } from "react";
import { moveHistory } from "../commands";
import { HistoryButtons } from "../components/HistoryNav";
import { PaneWhere } from "../components/Pane";
import { StatusMessage } from "../components/ErrorDetail";
import { Combobox } from "../complete/Combobox";
import { findResource, namespaceCandidates, resourceCandidates } from "../complete/complete";
import { useCatalog } from "../complete/useCatalog";
import { claimFocus } from "../editor/focus";
import type { CommandId } from "../keys/keymap";
import { relationshipControls } from "../relationships/model";
import { bridge, setUI } from "../store/store";
import * as S from "../store/state";
import type { AccessIdentity, SafetyRule } from "../transport/types";
import { IdentityForm } from "./IdentityForm";
import { accessOutcome, checkDescription, collectionCheck, customCheck, identityDescription, identityGroups, type AccessEntry, type AccessForm, type AccessState, type IdentityForm as IdentityDraft } from "./model";

const button = "rounded px-2 py-0.5 text-accent hover:bg-bg-hover disabled:opacity-40";
const input = "w-full rounded border border-border bg-bg px-2 py-1 text-fg outline-none focus:border-accent disabled:text-fg-muted";
const cell = "border-b border-border px-3 py-1 text-left";
const verbs = ["get", "list", "watch", "create", "update", "patch", "delete", "deletecollection", "bind", "escalate", "impersonate", "use"].map((value) => ({ value, label: value }));

export function AccessPane({ pane, rule, focused }: { pane: S.PaneState; rule?: SafetyRule; focused: boolean }) {
  const view = pane.relationships!, state = view.access!, root = view.root.object;
  const catalog = useCatalog(pane.spec.context, state.customOpen || state.identityForm.kind === "serviceAccount");
  const body = useRef<HTMLDivElement>(null);
  const requests = useRef(new Map<string, string>());
  const [formError, setFormError] = useState("");
  const update = (f: (a: AccessState) => AccessState) => setUI((s) => S.updatePane(s, pane.id, (p) => p.relationships?.id === view.id && p.relationships.access ? { ...p, relationships: { ...p.relationships, access: f(p.relationships.access) } } : p));
  const save = (change: Partial<AccessState>) => update((a) => ({ ...a, ...change }));
  const toBody = () => { setUI((s) => ({ ...S.focusPane(s, pane.id), focus: "access" })); body.current?.focus({ preventScroll: true }); };
  const toForm = () => setUI((s) => ({ ...S.focusPane(s, pane.id), focus: "accessform" }));
  const selected = Math.min(state.selected, Math.max(0, state.entries.length - 1));
  const current = state.entries[selected];
  const loading = !!state.identity && state.entries.some((e) => !e.result && !e.error);

  function cancel() {
    for (const request of requests.current.values()) void bridge().cancelRelationship(request).catch(() => {});
    requests.current.clear();
  }
  function chooseIdentity(identityForm: IdentityDraft, identity?: AccessIdentity) {
    cancel();
    update((a) => ({ ...a, identityForm, identity, entries: a.entries.map((e) => ({ ...e, result: undefined, error: undefined })) }));
    if (identity) for (const entry of state.entries) run(entry, identity);
  }
  function run(entry: AccessEntry, identity = state.identity) {
    if (!identity) return;
    const old = requests.current.get(entry.id);
    if (old) void bridge().cancelRelationship(old).catch(() => {});
    const request = crypto.randomUUID();
    requests.current.set(entry.id, request);
    update((a) => ({ ...a, entries: a.entries.map((e) => e.id === entry.id ? { ...entry, result: undefined, error: undefined } : e) }));
    void bridge().checkAccess(pane.serverId!, entry.check, identity, request).then((result) => {
      if (requests.current.get(entry.id) !== request) return;
      update((a) => ({ ...a, entries: a.entries.map((e) => e.id === entry.id ? { ...e, check: result.check, result } : e) }));
    }, (error) => {
      if (requests.current.get(entry.id) !== request) return;
      update((a) => ({ ...a, entries: a.entries.map((e) => e.id === entry.id ? { ...e, error: String((error as Error).message ?? error) } : e) }));
    }).finally(() => { if (requests.current.get(entry.id) === request) requests.current.delete(entry.id); });
  }
  useEffect(() => {
    // Returning through history keeps completed snapshots; cancelled requests restart.
    // Defer starts so React's development setup/cleanup probe cannot issue two reviews.
    let active = true;
    queueMicrotask(() => { if (active) for (const entry of state.entries) if (!entry.result && !entry.error) run(entry); });
    return () => {
      active = false;
      cancel();
    };
  }, [view.id]);
  useEffect(() => {
    if (!focused) return;
    const focus = () => body.current?.focus({ preventScroll: true });
    focus(); return claimFocus(focus);
  }, [focused, view.id]);
  useEffect(() => { body.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [selected]);

  function command(cmd: CommandId): boolean {
    switch (cmd) {
      case "row.down": save({ selected: Math.max(0, Math.min(state.entries.length - 1, selected + 1)) }); return true;
      case "row.up": save({ selected: Math.max(0, selected - 1) }); return true;
      case "row.first": save({ selected: 0 }); return true;
      case "row.last": save({ selected: Math.max(0, state.entries.length - 1) }); return true;
      case "source.refresh": for (const entry of state.entries) run(entry); return true;
      case "filter.blur": toBody(); return true;
      case "detail.close":
        if (pane.back?.length) void moveHistory("back", pane.id);
        else setUI((s) => S.closePane(s, pane.id));
        return true;
    }
    return false;
  }
  const control = useRef(command); control.current = command;
  useEffect(() => {
    const run = (cmd: CommandId) => control.current(cmd);
    relationshipControls.set(pane.id, run);
    return () => { if (relationshipControls.get(pane.id) === run) relationshipControls.delete(pane.id); };
  }, [pane.id]);

  const form = state.form;
  const known = findResource(catalog.resources, form.resource);
  const namespaced = known?.namespaced ?? (form.resource === root.resource ? state.namespaced : undefined);
  const collection = collectionCheck(form.verb.trim(), form.subresource.trim());
  const change = (key: keyof AccessForm, value: string) => { setFormError(""); update((a) => ({ ...a, form: { ...a.form, [key]: value } })); };
  function submit(form: AccessForm) {
    if (!state.identity) return;
    const version = root.apiVersion.split("/").at(-1) || "*";
    const check = customCheck(form, catalog.resources, { resource: root.resource, namespaced: state.namespaced, version });
    if (typeof check === "string") { setFormError(check); return; }
    setFormError("");
    const entry: AccessEntry = { id: "custom", label: "Custom check", check };
    update((a) => {
      const entries = [...a.entries.filter((e) => e.id !== "custom"), entry];
      return { ...a, entries, selected: entries.length - 1 };
    });
    run(entry); toBody();
  }
  const checkedAt = state.entries.map((e) => e.result?.checkedAt ?? "").sort().at(-1);
  const pod = !known?.group && known?.kind === "Pod" || form.resource === root.resource && root.apiVersion === "v1" && root.kind === "Pod";
  const subresources = (pod ? ["log", "exec", "portforward", "attach", "status", "ephemeralcontainers"] : ["scale", "status"]).map((value) => ({ value, label: value }));

  return <>
    <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-bg-elev px-2 py-1">
      <HistoryButtons pane={pane} />
      <PaneWhere pane={{ ...pane, spec: { ...pane.spec, namespace: root.namespace ?? "" }, type: root.resource, kind: root.kind }} rule={rule} />
      <span className="font-semibold text-accent">Access</span>
      <span className="min-w-0 truncate">{root.name || "custom check"}</span>
    </header>
    {view.root.recorded ? <div role="note" className="px-3 py-1 text-warn">Opened from recorded state; checks use current authorization for this resource name.</div> : null}
    <div ref={body} role="region" aria-label="Access checks" aria-busy={loading || undefined} tabIndex={0}
      className="min-h-0 flex-1 overflow-auto outline-none" onFocus={(e) => { if (e.target === e.currentTarget && !focused) toBody(); }}>
      <div className="border-b border-border px-3 py-2 text-small">
        <IdentityForm pane={pane.serverId!} form={state.identityForm} catalog={catalog} onFocus={toForm}
          onChange={(form) => chooseIdentity(form)} onCheck={(form, identity) => { chooseIdentity(form, identity); toBody(); }} />
        {rule?.readOnly ? <div className="mt-2 text-warn">Kubewing context is read-only; mutations remain disabled.</div> : null}
        <div role="status" aria-label="Access identity status" className="mt-2 text-fg-muted break-words">{state.identity ? `Checks for: ${identityDescription(state.identity)}` : "Identity changed. Press Check to run checks for this identity."}</div>
      </div>
      {state.entries.length ? <table aria-label="Kubernetes authorization" className="w-full border-collapse">
        <thead><tr><th className={cell}>Operation</th><th className={cell}>Kubernetes authorization</th></tr></thead>
        <tbody>{state.entries.map((entry, i) => {
          const outcome = state.identity ? accessOutcome(entry) : "Not checked";
          return <tr key={entry.id} aria-selected={i === selected} className={i === selected ? "bg-bg-hover" : ""}
            onClick={() => { save({ selected: i }); toBody(); }}>
            <td className={cell}>{entry.label}{entry.id === "custom" ? <div className="text-small text-fg-muted">{checkDescription(entry.check)}</div> : null}</td>
            <td className={`${cell} ${outcome === "Allowed" ? "text-added" : outcome === "Not allowed" ? "text-deleted" : outcome === "Couldn’t check" ? "text-warn" : "text-fg-muted"}`}>
              {outcome === "Allowed" ? "✓ " : outcome === "Not allowed" ? "✕ " : outcome === "Couldn’t check" ? "? " : ""}{outcome}
            </td>
          </tr>;
        })}</tbody>
      </table> : null}
      {current ? <section aria-label="Selected access check" className="border-b border-border px-3 py-2 text-small select-text" onFocus={toForm}>
        <div className="flex flex-wrap items-center gap-2"><span className="min-w-0 flex-1 break-words">{checkDescription(current.check)}</span>
          <button className={button} disabled={!state.identity} onClick={() => run(current)}>Recheck</button>
        </div>
        <div className="mt-2 space-y-1 break-words">
          {state.identity && state.identity.kind !== "self" ? <div>Groups: {identityGroups(current.result?.identity ?? state.identity).join(", ") || "none"}</div> : null}
          <div>API group: {current.check.group || "core"} · version: {current.check.version}</div>
          <div>{!state.identity ? "Choose an identity above to check access." : current.error || current.result?.reason || (current.result ? "The server supplied no reason." : "Waiting for the server…")}</div>
          {current.result?.evaluationError ? <div className="text-warn">Evaluation error: {current.result.evaluationError}</div> : null}
          {current.result?.allowed && current.result.denied ? <div className="text-warn">The server returned conflicting authorization decisions.</div> : null}
          {current.result ? <div className="text-fg-muted">Checked {new Date(current.result.checkedAt).toLocaleTimeString()}</div> : null}
        </div>
      </section> : null}
      <section className="px-3 py-2" onFocus={toForm}>
        <button className={button} aria-expanded={state.customOpen} onClick={() => save({ customOpen: !state.customOpen })}>{state.customOpen ? "▾" : "▸"} Custom check…</button>
        {state.customOpen ? <form aria-label="Custom access check" className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); submit(form); }}>
          <div className="grid grid-cols-1 gap-2 @lg/pane:grid-cols-2 @3xl/pane:grid-cols-3">
            <label className="text-small text-fg-muted">Resource
              <Combobox label="access resource" value={form.resource} onChange={(v) => change("resource", v)} candidates={resourceCandidates(catalog.resources).filter((c) => c.value !== "all")} className={input}
                placeholder="pods, deployments.apps, …" enterAccepts onSubmit={(v) => submit({ ...form, resource: v })}
                hint={catalog.errors?.resources || (catalog.loading ? "Loading resource types…" : undefined)} />
            </label>
            <label className="text-small text-fg-muted">Namespace {namespaced === false ? "(cluster-scoped)" : "(empty = all)"}
              <Combobox label="access namespace" value={namespaced === false ? "" : form.namespace} disabled={namespaced === false} onChange={(v) => change("namespace", v)} candidates={namespaceCandidates(catalog.namespaces)} className={input}
                enterAccepts onSubmit={(v) => submit({ ...form, namespace: v })} />
            </label>
            <label className="text-small text-fg-muted">Name {collection ? "(collection operation)" : "(optional)"}
              <input aria-label="access name" className={input} value={collection ? "" : form.name} disabled={collection} onChange={(e) => change("name", e.target.value)} />
            </label>
            <label className="text-small text-fg-muted">Verb
              <Combobox label="access verb" value={form.verb} onChange={(v) => change("verb", v)} candidates={verbs} className={input} enterAccepts onSubmit={(v) => submit({ ...form, verb: v })} />
            </label>
            <label className="text-small text-fg-muted">Subresource (optional)
              <Combobox label="access subresource" value={form.subresource} onChange={(v) => change("subresource", v)} candidates={subresources} className={input} placeholder="log, exec, scale, …" enterAccepts onSubmit={(v) => submit({ ...form, subresource: v })} />
            </label>
          </div>
          <div className="text-small text-fg-muted">Use a plural resource name, optionally followed by its API group. Completion accepts short names too.</div>
          {formError ? <div role="alert" className="text-warn">{formError}</div> : null}
          <button type="submit" className={button} disabled={!state.identity}>Check access</button>
        </form> : null}
      </section>
    </div>
    <footer className="shrink-0 border-t border-border bg-bg-elev px-3 py-1 text-small text-fg-muted">
      <div>Checks authorization only. Validation and admission can still reject an allowed request.</div>
      <div>{loading ? "Checking… · " : checkedAt ? `Checked ${new Date(checkedAt).toLocaleTimeString()} · ` : ""}↑↓ select · ⌘R recheck · Esc back</div>
      <StatusMessage pane={pane} className="block" />
    </footer>
  </>;
}
