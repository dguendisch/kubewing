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
      className="fixed inset-0 m-auto max-h-[85vh] w-[44rem] max-w-[95vw] overflow-hidden border-2 border-accent bg-bg-elev text-fg shadow-dialog backdrop:bg-bg/70"
      onCancel={(e) => { e.preventDefault(); if (!busy) request.cancel(); }}
    >
      <div className="flex max-h-[85vh] flex-col p-4">
        <h2 id="kubeconfig-trust-title" className="kw-label mb-3 shrink-0 font-semibold">Trust this kubeconfig?</h2>
        <p className="mb-3 shrink-0 text-fg-muted">Review the destination and access below before connecting. Trust only configurations from a source you can verify.</p>
        <div className="min-h-0 overflow-y-auto select-text">
          <dl className="mb-3 rounded border-l-2 border-accent bg-accent/5 px-3 py-2">
            <Field name="API server" value={r.server} emphasis="accent" />
          </dl>
          {r.command && <section aria-labelledby="kubeconfig-local-command" className="mb-3 rounded border-l-2 border-warn bg-warn/5 px-3 py-2">
            <h3 id="kubeconfig-local-command" className="mb-2 font-semibold text-warn">Runs locally on your computer</h3>
            <dl className="flex flex-col gap-2">
              <Field name="Local executable" value={r.command} emphasis="warn" />
              <Field name="Arguments (each quoted separately)" value={r.args ?? []} emphasis="warn" />
              <Field name="Environment overrides" value={r.env ?? []} />
              {r.pluginConfig && <Field name="Additional configuration sent to the program" value={r.pluginConfig} />}
            </dl>
          </section>}
          <dl className="flex flex-col gap-2">
            <Field name="Context" value={r.context} />
            <Field name="Source" value={r.sources} />
            <Field name="Authentication" value={r.authentication} />
            {r.user && <Field name="Credential entry" value={r.user} />}
            {r.userSource && <Field name="Credentials from" value={r.userSource} />}
            <Field name="TLS verification" value={r.insecure ? "disabled" : r.server.startsWith("https:") ? "enabled" : "none (HTTP)"} />
            {r.caFingerprint && <Field name="Embedded CA bundle (SHA-256)" value={r.caFingerprint} />}
            {r.tlsName && <Field name="TLS server name" value={r.tlsName} />}
            <Field name="Proxy" value={r.proxy || "No kubeconfig override; system proxy environment applies"} />
            {r.files.map((f) => <Field key={f.kind} name={f.kind} value={f.path} />)}
          </dl>
          {r.warnings.length > 0 && <ul className="my-3 list-disc space-y-2 pl-5 text-warn">{r.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        </div>
        <div className="shrink-0">
          <label className="my-3 flex items-center gap-2">
            <input type="checkbox" checked={remember} disabled={busy} onChange={(e) => setRemember(e.target.checked)} />
            Remember approval for these settings and credentials
          </label>
          {error && <p role="alert" className="my-2 text-deleted">{error}</p>}
          <div className="flex justify-end gap-3">
            <button ref={cancel} autoFocus disabled={busy} onClick={() => request.cancel()} className="rounded border border-border px-3 py-1 outline-none focus:border-accent focus:bg-accent/15">Cancel</button>
            <button disabled={busy} onClick={() => void approve()} className="rounded border border-accent px-3 py-1 outline-none focus:bg-accent/15">{busy ? "Approving…" : "Trust and continue"}</button>
          </div>
        </div>
      </div>
    </dialog>
  );
}

function Field({ name, value, emphasis }: { name: string; value: unknown; emphasis?: "accent" | "warn" }) {
  const highlight = emphasis === "accent" ? "font-semibold text-accent" : emphasis === "warn" ? "font-semibold text-warn" : "";
  return <div><dt className="text-fg-muted">{name}</dt><dd><pre className={`whitespace-pre-wrap break-all ${highlight}`} dir="ltr">{trustValue(value)}</pre></dd></div>;
}
