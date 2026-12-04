import { defineConfig } from "vitest/config";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";

declare const process: { env: Record<string, string | undefined> }; // no @types/node

export default defineConfig({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()],
  // headless/E2E mode talks to the Go backend via WebSocket (see src/transport)
  server: { proxy: { "/kw-ws": { target: `ws://127.0.0.1:${process.env.KW_BACKEND_PORT ?? 7777}`, ws: true } } },
  cacheDir: process.env.KW_VITE_CACHE,
  // pre-bundle the lazily imported Monaco at startup: discovering it on first
  // use makes the dev server re-optimize and reload mid-import
  optimizeDeps: { include: [
    "monaco-editor/editor/editor.api.js",
    "monaco-editor/editor/contrib/hover/browser/hoverContribution.js",
    "monaco-editor/editor/contrib/colorPicker/browser/colorPickerContribution.js",
  ] },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
