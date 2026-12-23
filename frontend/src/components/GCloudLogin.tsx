import { useEffect, useRef, useState } from "react";
import { bridge } from "../store/store";
import { Terminal } from "../term/Terminal";
import { b64encode, sessions } from "../term/sessions";
import { gcloudSignIn, useGCloudLogin, type GCloudLoginRequest } from "../transport/gcloud";
import { reconnectCluster } from "../commands";

export function GCloudLogin() {
  const request = useGCloudLogin((s) => s.request);
  // A connected cluster's credentials expired: sign in, then reconnect it.
  // Cancelled, the panes keep the error; Reconnect offers the login again.
  useEffect(() => bridge().onGCloudLogin((o) => {
    gcloudSignIn(o.message).then(() => reconnectCluster(o.cluster), () => {});
  }), []);
  return request ? <Login request={request} /> : null;
}

function Login({ request }: { request: GCloudLoginRequest }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const run = useRef<HTMLButtonElement>(null);
  const [session, setSession] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    // showModal focuses the first control (the error's disclosure): ⏎ signs in
    run.current?.focus();
    return () => d.close();
  }, []);
  useEffect(() => () => { if (session) sessions.drop(session); }, [session]);
  const start = async () => {
    setBusy(true);
    setError("");
    setSession(undefined);
    try { setSession(await request.start()); }
    catch (e) { setError(String(e)); setBusy(false); }
  };
  return <dialog
    ref={dialog}
    aria-labelledby="gcloud-login-title"
    className="fixed inset-0 m-auto max-h-[90vh] w-[56rem] max-w-[95vw] overflow-hidden border-2 border-accent bg-bg-elev text-fg shadow-dialog backdrop:bg-bg/70"
    onCancel={(e) => { e.preventDefault(); request.cancel(); }}
  >
    <div className="flex max-h-[90vh] flex-col gap-3 p-4">
      <h2 id="gcloud-login-title" className="kw-label shrink-0 font-semibold">Google Cloud sign-in required</h2>
      <p className="shrink-0 text-fg-muted">Sign in with gcloud using the browser or prompts below. Kubewing will retry the cluster connection after a successful login.</p>
      <details className="shrink-0">
        <summary className="cursor-pointer">Connection error</summary>
        <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-words select-text">{request.message}</pre>
      </details>
      {session && <div className="h-[24rem] min-h-0 shrink overflow-hidden border border-border bg-bg">
        <Terminal session={session} focused={busy}
          onInput={(data) => { void bridge().sessionInput(session, b64encode(data)); }}
          onResize={(cols, rows) => { void bridge().sessionResize(session, cols, rows); }}
          onExit={(code) => {
            if (String(code) === "0") request.complete();
            else { setBusy(false); setError(`gcloud auth login ended: ${code}. Try again or cancel to return to the connection error.`); }
          }}
        />
      </div>}
      {error && <p role="alert" className="shrink-0 text-deleted">{error}</p>}
      <div className="flex shrink-0 justify-end gap-3">
        <button onClick={() => request.cancel()} className="rounded border border-border px-3 py-1 outline-none focus:border-accent">Cancel</button>
        <button ref={run} disabled={busy} onClick={() => void start()} className="rounded border border-accent px-3 py-1 outline-none focus:bg-accent/15">{busy ? "Waiting for sign-in…" : "Run gcloud auth login"}</button>
      </div>
    </div>
  </dialog>;
}
