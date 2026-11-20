import { useEffect, useRef, useState } from "react";
import { trustValue, useKubeconfigTrust, type TrustRequest } from "../transport/trust";

export function KubeconfigTrust() {
  const request = useKubeconfigTrust((s) => s.requests[0]);
  return request ? <Review key={request.review.id} request={request} /> : null;
}

function Review({ request }: { request: TrustRequest }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const r = request.review;
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    cancel.current?.focus();
    return () => d.close();
  }, []);
  const approve = async () => {
    setBusy(true);
    setError("");
    try { await request.approve(remember); }
    catch (e) { setError(String(e)); setBusy(false); }
  };
  return (
    <dialog
      ref={dialog}
      data-kubeconfig-trust
      aria-labelledby="kubeconfig-trust-title"
      className="fixed inset-0 m-auto max-h-[85vh] w-[44rem] max-w-[95vw] overflow-auto border-2 border-accent bg-bg-elev p-4 text-fg shadow-dialog backdrop:bg-bg/70"
      onCancel={(e) => { e.preventDefault(); if (!busy) request.cancel(); }}
    >
      <h2 id="kubeconfig-trust-title" className="mb-3 font-semibold">Trust this kubeconfig?</h2>
      <p className="mb-3 text-fg-muted">Review the destination and access below before connecting. Trust only configurations from a source you can verify. Read-only cluster rules do not restrict local programs or file access.</p>
      <dl className="flex flex-col gap-2 select-text">
        <Field name="Context" value={r.context} />
        <Field name="Source" value={r.sources} />
        <Field name="API server" value={r.server} />
        <Field name="Authentication" value={r.authentication} />
        {r.user && <Field name="Credential entry" value={r.user} />}
        {r.userSource && <Field name="Credentials from" value={r.userSource} />}
        <Field name="TLS verification" value={r.insecure ? "disabled" : r.server.startsWith("https:") ? "enabled" : "none (HTTP)"} />
        {r.caFingerprint && <Field name="Embedded CA bundle (SHA-256)" value={r.caFingerprint} />}
        {r.tlsName && <Field name="TLS server name" value={r.tlsName} />}
        <Field name="Proxy" value={r.proxy || "No kubeconfig override; system proxy environment applies"} />
        {r.files.map((f) => <Field key={f.kind} name={f.kind} value={f.path} />)}
        {r.command && <>
          <Field name="Local executable" value={r.command} />
          <Field name="Arguments (each quoted separately)" value={r.args ?? []} />
          <Field name="Environment overrides" value={r.env ?? []} />
          {r.pluginConfig && <Field name="Additional configuration sent to the program" value={r.pluginConfig} />}
        </>}
      </dl>
      {r.warnings.length > 0 && <ul className="my-3 list-disc space-y-2 pl-5 text-warn">{r.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      <label className="my-3 flex items-center gap-2">
        <input type="checkbox" checked={remember} disabled={busy} onChange={(e) => setRemember(e.target.checked)} />
        Remember approval for these settings and credentials
      </label>
      {error && <p role="alert" className="my-2 text-deleted">{error}</p>}
      <div className="flex justify-end gap-3">
        <button ref={cancel} autoFocus disabled={busy} onClick={() => request.cancel()} className="rounded border border-border px-3 py-1 outline-none focus:border-accent focus:bg-accent/15">Cancel</button>
        <button disabled={busy} onClick={() => void approve()} className="rounded border border-accent px-3 py-1 outline-none focus:bg-accent/15">{busy ? "Approving…" : "Trust and continue"}</button>
      </div>
    </dialog>
  );
}

function Field({ name, value }: { name: string; value: unknown }) {
  return <div><dt className="text-fg-muted">{name}</dt><dd><pre className="whitespace-pre-wrap break-all" dir="ltr">{trustValue(value)}</pre></dd></div>;
}
