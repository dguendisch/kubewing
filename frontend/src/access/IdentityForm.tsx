import { useEffect, useState } from "react";
import { Combobox } from "../complete/Combobox";
import { namespaceCandidates } from "../complete/complete";
import type { CatalogState } from "../complete/useCatalog";
import { bridge } from "../store/store";
import type { AccessIdentity } from "../transport/types";
import { accessIdentity, type IdentityForm as Form } from "./model";

const input = "w-full rounded border border-border bg-bg px-2 py-1 text-fg outline-none focus:border-accent";

function useServiceAccounts(pane: string, namespace: string, active: boolean) {
  const [result, setResult] = useState({ pane: "", namespace: "", names: [] as string[], hint: "" });
  useEffect(() => {
    if (!active || !namespace) return;
    let stopped = false;
    const request = crypto.randomUUID();
    // Debounce namespace edits, and cancel both the timer and in-flight lookup.
    const timer = setTimeout(() => {
      void bridge().accessServiceAccounts(pane, namespace, request).then((r) => {
        if (!stopped) setResult({ pane, namespace, names: r.names ?? [], hint: r.more ? "Showing the first 200 accounts; you can type another name." : "" });
      }, (err) => {
        if (!stopped) setResult({ pane, namespace, names: [], hint: `Completion unavailable; type a name. ${String((err as Error).message ?? err)}` });
      });
    }, 200);
    return () => { stopped = true; clearTimeout(timer); void bridge().cancelRelationship(request).catch(() => {}); };
  }, [pane, namespace, active]);
  return active && namespace && result.pane === pane && result.namespace === namespace ? result : { names: [], hint: namespace ? "Loading service accounts…" : "Enter a namespace, then choose or type a name." };
}

export function IdentityForm({ pane, form, catalog, onChange, onCheck, onFocus }: {
  pane: string; form: Form; catalog: CatalogState;
  onChange: (form: Form) => void; onCheck: (form: Form, identity: AccessIdentity) => void; onFocus: () => void;
}) {
  const [error, setError] = useState("");
  const accounts = useServiceAccounts(pane, form.namespace.trim(), form.kind === "serviceAccount");
  const change = (next: Form) => { setError(""); onChange(next); };
  function submit(next: Form) {
    const identity = accessIdentity(next);
    if (typeof identity === "string") { setError(identity); return; }
    setError(""); onCheck(next, identity);
  }
  return <form aria-label="Access identity" onFocus={onFocus} onSubmit={(e) => { e.preventDefault(); submit(form); }} className="space-y-2">
    <label className="flex items-center gap-2">Check as
      <select aria-label="Check as" className="min-w-0 rounded border border-border bg-bg px-2 py-1 text-accent outline-none focus:border-accent" value={form.kind}
        onChange={(e) => { const next = { ...form, kind: e.target.value as Form["kind"] }; if (next.kind === "self") submit(next); else change(next); }}>
        <option value="self">Current connection</option><option value="serviceAccount">Service account</option><option value="user">User</option>
      </select>
    </label>
    {form.kind === "serviceAccount" ? <>
      <div className="grid grid-cols-1 gap-2 @lg/pane:grid-cols-2">
        <label className="text-fg-muted">Namespace
          <Combobox label="identity namespace" value={form.namespace} onChange={(namespace) => change({ ...form, namespace, name: "" })} candidates={namespaceCandidates(catalog.namespaces).filter((c) => c.value !== "")} className={input}
            hint={catalog.errors?.namespaces} enterAccepts />
        </label>
        <label className="text-fg-muted">Service account
          <Combobox label="identity service account" value={form.name} onChange={(name) => change({ ...form, name })} candidates={accounts.names.map((value) => ({ value, label: value }))} className={input}
            hint={accounts.hint || undefined} enterAccepts onSubmit={(name) => submit({ ...form, name })} />
        </label>
      </div>
      <div className="text-fg-muted">Includes the standard service account groups and system:authenticated.</div>
    </> : form.kind === "user" ? <>
      <div className="grid grid-cols-1 gap-2 @lg/pane:grid-cols-2">
        <label className="text-fg-muted">Username<input aria-label="identity username" className={input} value={form.user} onChange={(e) => change({ ...form, user: e.target.value })} autoComplete="off" /></label>
        <label className="text-fg-muted">Groups (comma-separated)<input aria-label="identity groups" className={input} value={form.groups} onChange={(e) => change({ ...form, groups: e.target.value })} placeholder="system:authenticated, team:readers" autoComplete="off" /></label>
      </div>
      <div className="text-fg-muted">Kubernetes does not look up this user’s groups. Enter all groups to check, including system:authenticated if applicable; empty means no groups.</div>
    </> : null}
    {error ? <div role="alert" className="text-warn">{error}</div> : null}
    {form.kind !== "self" ? <button type="submit" className="rounded px-2 py-0.5 text-accent hover:bg-bg-hover">Check</button> : null}
  </form>;
}
