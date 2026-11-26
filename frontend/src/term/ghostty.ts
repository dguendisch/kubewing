import { useEffect, useState } from "react";
import { Ghostty } from "ghostty-web";
import wasmURL from "./vendor/ghostty-vt.wasm?url";

// Share compiled code, not mutable WASM memory. Ghostty 0.4 can expose freed
// terminal pages in a later terminal, including during resize; clearing just
// the initial viewport does not prevent that. Each emulator owns an instance.
export function createGhostty(module: WebAssembly.Module): Ghostty {
  const instance = new WebAssembly.Instance(module, {
    env: {
      log: (ptr: number, len: number) => {
        const memory = instance.exports.memory as WebAssembly.Memory;
        console.log("[ghostty-vt]", new TextDecoder().decode(new Uint8Array(memory.buffer, ptr, len)));
      },
    },
  });
  return new Ghostty(instance);
}

// A bundled asset, including in the Wails build: no CDN or runtime network dependency.
let loaded: WebAssembly.Module | undefined;
let pending: Promise<WebAssembly.Module> | undefined;
export function useGhosttyModule(): WebAssembly.Module | undefined {
  const [module, setModule] = useState(loaded);
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    let alive = true;
    pending ??= fetch(wasmURL).then(async (response) => {
      if (!response.ok) throw new Error("Failed to load terminal: " + response.status + " " + response.statusText);
      return (loaded = await WebAssembly.compile(await response.arrayBuffer()));
    }).catch((e) => {
      pending = undefined; // the pane's error boundary offers retry
      throw e;
    });
    pending.then((m) => { if (alive) setModule(m); }, (e) => { if (alive) setError(e); });
    return () => { alive = false; };
  }, []);
  if (error) throw error;
  return module;
}
