import { defineConfig } from "@playwright/test";
import { BACKEND_PORT, VITE_PORT } from "./e2e/ports";

declare const process: { env: Record<string, string | undefined> }; // no @types/node

// backends keep state (favorites, history, sessions): each worker gets its own backend and Vite server
const workers = Number(process.env.E2E_WORKERS || 2);
if (!Number.isInteger(workers) || workers < 1) throw new Error(`E2E_WORKERS: not a positive integer: ${process.env.E2E_WORKERS}`);

/**
 * E2E on meaning: Chromium against the headless Go backend replaying
 * scenario tapes (../testdata/tapes). Assertions use window.__kw.inspect()
 * and ARIA snapshots, never pixels.
 */
export default defineConfig({
  testDir: "e2e",
  timeout: 20_000,
  // parallel workers share the CPU: Monaco's first load can take over the default 5s
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers,
  use: { viewport: { width: 1400, height: 800 } },
  webServer: [
    {
      // KUBECONFIG: an empty one, never the developer's: a tape pane is the "current context", and
      // what kubewing reads from a real kubeconfig's (gardenlogin: ⌘⇧P's target) would leak in
      command: `bash e2e/backend.sh ${workers}`,
      url: `http://127.0.0.1:${BACKEND_PORT + workers - 1}/healthz`,
      reuseExistingServer: false,
      timeout: 120_000,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
      stdout: "pipe",
    },
    ...Array.from({ length: workers }, (_, i) => ({
      // own dependency cache: concurrent servers must not re-optimize each other's
      command: `VITE_KW_TRANSPORT=ws KW_BACKEND_PORT=${BACKEND_PORT + i} KW_VITE_CACHE=node_modules/.vite/e2e-${i}`
        + ` ./node_modules/.bin/vite --host 127.0.0.1 --port ${VITE_PORT + i} --strictPort`,
      url: `http://127.0.0.1:${VITE_PORT + i}`,
      reuseExistingServer: false,
      timeout: 60_000,
    })),
  ],
});
